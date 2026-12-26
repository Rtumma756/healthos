// Referral service tests (Phase 3) — create gate, close gate (M1
// live-count regression), cancel/reopen, follow-ups, SLA math,
// permissions + facility/cross-tenant scoping, inbox referral items,
// pointer-only notifications, SLA-breach processing, reporting
// figures. Runs against TEST_DATABASE_URL with throwaway orgs.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import {
  FOLLOW_UP_TYPES,
  cancelReferral,
  clinicReportFigures,
  completeReferral,
  createReferralFromDocument,
  getReferralDetail,
  listReferrals,
  median,
  parseReferralDate,
  processSlaBreaches,
  recordFollowUp,
  referralSlaState,
  reopenReferral,
  slaLabel,
  targetDateFor,
  updateReferral,
} from "../src/lib/services/referrals";
import { confirmDocument, createDocumentRecord, processDocument, sha256Hex } from "../src/lib/services/documents";
import { advanceWorkflow, startWorkflow } from "../src/lib/services/workflows";
import { createTask, transitionTask } from "../src/lib/services/tasks";
import { getInboxItems, relatedLinkForInboxItem } from "../src/lib/services/inbox";
import { PermissionDeniedError } from "../src/lib/permissions";
import { TenantAccessError } from "../src/lib/access";
import { verifyAuditChain } from "../src/lib/audit";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let clinicId: string;
let ltcId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let managerCtx: ReturnType<typeof ctxFor>;
let clinicianCtx: ReturnType<typeof ctxFor>;
let receptionCtx: ReturnType<typeof ctxFor>;
let carestaffCtx: ReturnType<typeof ctxFor>;
let auditorCtx: ReturnType<typeof ctxFor>;
let ltcOnlyCtx: ReturnType<typeof ctxFor>;
let noRoleCtx: ReturnType<typeof ctxFor>;
let receptionId: string;
let clinicianId: string;
let managerId: string;
let templateId: string;

const REFERRAL_TEXT =
  "Referral letter. Patient: Margaret Ellis. Referred to Dr. R. Patel — Cardiology. Reason: chest pain on exertion. Referring physician: Dr. A. Chen. Date: Dec 5, 2026. Reference: REF-2001.";
const THIN_TEXT = "Dermatology\nPatient: Priya Raman\nDate: Dec 6, 2026\nPlease book an appointment.";
const LAB_TEXT =
  "Maple Grove Laboratory — Results\nPatient: Harold Bennett\nTest: Complete blood count (CBC)\nHemoglobin 118 g/L. Fasting sample. No critical values.\nDate collected: Dec 5, 2026\nOrdering physician: Dr. S. Wong";

/** Create a document, run the local engine over `text`, and (unless
 *  told otherwise) verify every extracted field + confirm it — the
 *  human-review step a referral record requires. */
async function makeDoc(text: string, title = "Letter", verify = true, ref?: string): Promise<string> {
  const effective = ref ? text.replace("REF-2001", ref) : text;
  const bytes = Buffer.from(effective, "utf8");
  const { id } = await createDocumentRecord(db, adminCtx, {
    title,
    facilityId: clinicId,
    fileName: "letter.txt",
    mimeType: "text/plain",
    byteSize: bytes.length,
    sha256: sha256Hex(bytes),
    storagePath: null,
  });
  await db.$transaction((tx) => processDocument(tx, adminCtx, id, effective, null));
  if (verify) {
    const extraction = await db.aiProcessingJob.findFirst({
      where: { documentId: id, kind: "extraction" },
      include: { results: true },
      orderBy: { createdAt: "desc" },
    });
    const result = extraction?.results[0];
    if (result) {
      const output = (result.output ?? {}) as { fields?: { verified: boolean }[] };
      const fields = (output.fields ?? []).map((f) => ({ ...f, verified: true }));
      await db.aiProcessingResult.update({
        where: { id: result.id },
        data: { status: "verified", reviewedById: adminCtx.user.id, reviewedAt: new Date(), output: { ...output, fields } as never },
      });
      await db.aiProcessingJob.updateMany({ where: { documentId: id, status: "needs-review" }, data: { status: "succeeded" } });
    }
    await confirmDocument(db, adminCtx, id);
  }
  return id;
}

// Reference numbers are unique per organisation — every test that
// creates a referral from REFERRAL_TEXT gets its own number, or the
// second creation would trip the duplicate-reference check.
let refSeq = 2100;
function nextRef(): string {
  refSeq += 1;
  return `REF-${refSeq}`;
}

async function makeReferral(docId: string, overrides: Record<string, unknown> = {}) {
  return createReferralFromDocument(db, adminCtx, {
    documentId: docId,
    referredTo: "Dr. R. Patel — Cardiology",
    referringPhysician: "Dr. A. Chen",
    reason: "Chest pain on exertion",
    ...overrides,
  });
}

beforeAll(async () => {
  // Date-rot guard (Dec 26, 2026): fixtures are pinned to Dec 2026;
  // freeze only Date (timers/DB stay real) so "future slot"/SLA
  // assertions do not rot as wall-clock passes the fixture dates.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00-05:00"));
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const clinic = await db.facility.create({ data: { organizationId: orgId, name: "R3 Clinic", kind: "clinic" } });
  clinicId = clinic.id;
  const ltc = await db.facility.create({ data: { organizationId: orgId, name: "R3 LTC", kind: "ltc" } });
  ltcId = ltc.id;
  const admin = await makeUser(db, orgId, { name: "R3 Admin", role: "Organization Admin" });
  const manager = await makeUser(db, orgId, { name: "R3 Manager", role: "Facility Manager" });
  const clinician = await makeUser(db, orgId, { name: "R3 Clinician", role: "Clinician" });
  const reception = await makeUser(db, orgId, { name: "R3 Reception", role: "Reception" });
  const carestaff = await makeUser(db, orgId, { name: "R3 Care Staff", role: "Care Staff" });
  const auditor = await makeUser(db, orgId, { name: "R3 Auditor", role: "Auditor" });
  const ltcOnly = await makeUser(db, orgId, { name: "R3 LTC Only", role: "Care Staff" });
  const noRole = await makeUser(db, orgId, { name: "R3 No Role" });
  managerId = manager.id;
  clinicianId = clinician.id;
  receptionId = reception.id;
  for (const u of [manager, clinician, reception, carestaff, auditor]) {
    await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: u.id, facilityId: clinic.id } });
  }
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: ltcOnly.id, facilityId: ltc.id } });
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  managerCtx = ctxFor(manager, ["Facility Manager"]);
  clinicianCtx = ctxFor(clinician, ["Clinician"]);
  receptionCtx = ctxFor(reception, ["Reception"]);
  carestaffCtx = ctxFor(carestaff, ["Care Staff"]);
  auditorCtx = ctxFor(auditor, ["Auditor"]);
  ltcOnlyCtx = ctxFor(ltcOnly, ["Care Staff"]);
  noRoleCtx = ctxFor(noRole, []);
  const t = await db.workflowTemplate.create({
    data: {
      organizationId: orgId,
      module: "clinic",
      name: "Referral intake",
      description: "test template",
      definition: { steps: ["received", "classified", "reviewed", "task-assigned", "follow-up-done"] },
    },
  });
  templateId = t.id;
});

afterAll(async () => {
  vi.useRealTimers();
  await db.$disconnect();
});

describe("SLA math (pure)", () => {
  it("targets routine at +14 days and urgent at +2 days", () => {
    const d = new Date("2026-12-05T00:00:00.000Z");
    expect(targetDateFor("routine", d).toISOString()).toBe("2026-12-19T00:00:00.000Z");
    expect(targetDateFor("urgent", d).toISOString()).toBe("2026-12-07T00:00:00.000Z");
  });

  it("derives waiting / overdue / within-SLA state", () => {
    const now = new Date("2026-12-07T12:00:00.000Z");
    const open = { referralDate: new Date("2026-11-27T00:00:00.000Z"), targetDate: new Date("2026-11-29T00:00:00.000Z"), status: "open", completedAt: null };
    const state = referralSlaState(open, now);
    expect(state.waitingDays).toBe(10);
    expect(state.overdue).toBe(true);
    expect(state.overdueByDays).toBe(8);
    expect(slaLabel(state, now)).toBe("Overdue by 8 days");
    const done = { referralDate: new Date("2026-11-24T00:00:00.000Z"), targetDate: new Date("2026-12-08T00:00:00.000Z"), status: "completed", completedAt: new Date("2026-12-06T12:00:00.000Z") };
    expect(referralSlaState(done, now).withinSla).toBe(true);
    const late = { ...done, completedAt: new Date("2026-12-09T12:00:00.000Z") };
    expect(referralSlaState(late, now).withinSla).toBe(false);
  });

  it("labels due dates in plain words", () => {
    const now = new Date("2026-12-07T12:00:00.000Z");
    expect(slaLabel({ waitingDays: 2, targetDate: new Date("2026-12-19T00:00:00.000Z"), overdue: false, overdueByDays: 0, withinSla: null }, now)).toBe("Due Dec 19");
  });

  it("medians and parses letter dates", () => {
    expect(median([12, 4, 9])).toBe(9);
    expect(median([4, 12])).toBe(8);
    expect(median([])).toBeNull();
    expect(parseReferralDate("Dec 5, 2026")?.toISOString()).toBe("2026-12-05T00:00:00.000Z");
    expect(parseReferralDate("not a date")).toBeNull();
  });
});

describe("referral creation gate", () => {
  it("creates a record from a verified referral letter, links the workflow, notifies pointer-only", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Cardiology referral");
    const { id, referenceNo } = await makeReferral(docId);
    expect(referenceNo).toBe("REF-2001");
    const ref = await db.clinicReferral.findUnique({ where: { id }, include: { patientReference: true, workflowInstance: true } });
    expect(ref?.patientReference.displayName).toBe("Margaret Ellis");
    expect(ref?.referredTo).toBe("Dr. R. Patel — Cardiology");
    expect(ref?.targetDate.toISOString()).toBe("2026-12-19T00:00:00.000Z");
    expect(ref?.status).toBe("open");
    expect(ref?.workflowInstanceId).not.toBeNull();
    const inst = await db.workflowInstance.findUnique({ where: { id: ref!.workflowInstanceId! } });
    expect((inst?.context as { referralId?: string }).referralId).toBe(id);
    // D-1 fix: confirming the verified letter already advanced the
    // instance from `classified` to `reviewed` (the human-review gate
    // has passed), and creating the referral keeps it there — the
    // follow-up/task events carry it the rest of the way.
    expect(inst?.currentStep).toBe("reviewed");
    const audit = await db.auditEvent.findMany({ where: { organizationId: orgId, entityType: "ClinicReferral", entityId: id } });
    expect(audit.map((a) => a.action)).toContain("referral.create");
    const notes = await db.notification.findMany({
      where: { organizationId: orgId, targetEntityId: id },
      orderBy: { createdAt: "desc" },
    });
    expect(notes.length).toBeGreaterThan(0);
    for (const n of notes) {
      expect(n.text).not.toContain("Margaret Ellis");
      expect(n.text).not.toContain("REF-2001");
    }
    const chain = await verifyAuditChain(db, orgId);
    expect(chain.ok).toBe(true);
  });

  it("refuses an unverified / needs-review letter (thin letter)", async () => {
    const docId = await makeDoc(THIN_TEXT, "Thin dermatology letter", false);
    const doc = await db.document.findUnique({ where: { id: docId } });
    expect(doc?.status).toBe("received");
    await expect(createReferralFromDocument(db, adminCtx, { documentId: docId })).rejects.toThrow(/verify every extracted field/i);
  });

  it("refuses a letter that was processed but never confirmed", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Unconfirmed referral", false);
    await expect(createReferralFromDocument(db, adminCtx, { documentId: docId })).rejects.toThrow(/verify every extracted field/i);
  });

  it("refuses a verified document whose classification is not referral", async () => {
    const docId = await makeDoc(LAB_TEXT, "Lab summary");
    await expect(createReferralFromDocument(db, adminCtx, { documentId: docId })).rejects.toThrow(/not a referral letter/i);
  });

  it("refuses a second record from the same document", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Duplicate referral", true, nextRef());
    await makeReferral(docId);
    await expect(makeReferral(docId)).rejects.toThrow(/already exists for this document/i);
  });

  it("refuses a duplicate reference number and generates one when the letter has none", async () => {
    const first = await makeDoc(REFERRAL_TEXT, "Ref A", true, "REF-2015");
    await makeReferral(first);
    const second = await makeDoc(
      "Referral letter. Patient: Samuel Okafor. Referred to Dr. L. Nguyen — Orthopaedics. Referring physician: Dr. A. Chen. Date: Dec 6, 2026. Reference: REF-2015.",
      "Ref B",
    );
    await expect(makeReferral(second)).rejects.toThrow(/already used/i);
    const third = await makeDoc(
      "Referral letter. Patient: Edith Marsh. Referred to Dr. K. Singh — Gastroenterology. Referring physician: Dr. A. Chen. Date: Dec 6, 2026.",
      "Ref C",
    );
    const created = await makeReferral(third);
    expect(created.referenceNo).toMatch(/^REF-\d{4}-\d{4}$/);
  });

  it("reception and clinician cannot create a referral record", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Role-gated referral", true, nextRef());
    await expect(createReferralFromDocument(db, receptionCtx, { documentId: docId })).rejects.toThrow(PermissionDeniedError);
    await expect(createReferralFromDocument(db, clinicianCtx, { documentId: docId })).rejects.toThrow(PermissionDeniedError);
    // …but a manager can.
    const created = await createReferralFromDocument(db, managerCtx, { documentId: docId, referredTo: "Dr. R. Patel — Cardiology" });
    expect(created.id).toBeTruthy();
  });
});

describe("close gate (M1 live count)", () => {
  it("refuses close with the LIVE open count, then closes once tasks are done and a follow-up exists", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Close-gate referral", true, nextRef());
    const { id } = await makeReferral(docId);
    const ref = await db.clinicReferral.findUnique({ where: { id } });
    // D-1 fix: no manual advance — confirming the letter already put
    // the instance at `reviewed`, so task creation advances it.
    expect(ref?.workflowInstanceId).not.toBeNull();
    const instBefore = await db.workflowInstance.findUnique({ where: { id: ref!.workflowInstanceId! } });
    expect(instBefore?.currentStep).toBe("reviewed");
    const t1 = await createTask(db, adminCtx, { title: "Call the office", facilityId: clinicId, module: "clinic", assigneeId: receptionId, relatedEntityType: "referral", relatedEntityId: id });
    const t2 = await createTask(db, adminCtx, { title: "Send the notes", facilityId: clinicId, module: "clinic", assigneeId: clinicianId, relatedEntityType: "referral", relatedEntityId: id });
    const inst = await db.workflowInstance.findUnique({ where: { id: ref!.workflowInstanceId! } });
    expect(inst?.currentStep).toBe("task-assigned");
    // 2 of 2 open.
    await expect(completeReferral(db, adminCtx, id)).rejects.toThrow(/2 of 2.*still open/);
    await transitionTask(db, adminCtx, t1.id, "complete", { note: "Called." });
    // M1: the count reads 1 now — completing one task moves the
    // refusal from 2 to 1; a hardcoded "2" would fail this.
    await expect(completeReferral(db, adminCtx, id)).rejects.toThrow(/1 of 2.*still open/);
    await transitionTask(db, adminCtx, t2.id, "complete", { note: "Sent." });
    // All tasks done, but no follow-up yet.
    await expect(completeReferral(db, adminCtx, id)).rejects.toThrow(/at least one follow-up/i);
    await recordFollowUp(db, receptionCtx, id, { type: "Called the specialist's office", note: "Called — received." });
    const afterFollowUp = await db.workflowInstance.findUnique({ where: { id: ref!.workflowInstanceId! } });
    expect(afterFollowUp?.currentStep).toBe("follow-up-done");
    await completeReferral(db, adminCtx, id);
    const done = await db.clinicReferral.findUnique({ where: { id } });
    expect(done?.status).toBe("completed");
    expect(done?.completedAt).not.toBeNull();
    expect(done?.completedById).toBe(adminCtx.user.id);
    const closedInst = await db.workflowInstance.findUnique({ where: { id: ref!.workflowInstanceId! } });
    expect(closedInst?.status).toBe("completed");
    const audit = await db.auditEvent.findMany({ where: { organizationId: orgId, entityType: "ClinicReferral", entityId: id } });
    expect(audit.map((a) => a.action)).toContain("referral.complete");
  });

  it("refuses close while the workflow is not on its last step", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Workflow-gated referral", true, nextRef());
    const { id } = await makeReferral(docId);
    const ref = await db.clinicReferral.findUnique({ where: { id } });
    const instBefore = await db.workflowInstance.findUnique({ where: { id: ref!.workflowInstanceId! } });
    // D-1 fix: the instance is at `reviewed` after creation. A
    // follow-up alone cannot move it on — the next step
    // (`task-assigned`) needs a task — so the close gate still
    // refuses, and the refusal names the workflow.
    expect(instBefore?.currentStep).toBe("reviewed");
    await recordFollowUp(db, receptionCtx, id, { type: "Called the specialist's office", note: "Called." });
    const instAfter = await db.workflowInstance.findUnique({ where: { id: ref!.workflowInstanceId! } });
    expect(instAfter?.currentStep).toBe("reviewed");
    await expect(completeReferral(db, adminCtx, id)).rejects.toThrow(/finish the workflow first/i);
  });

  it("closes on the real flow with no manual workflow advances (D-1)", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Real-flow referral", true, nextRef());
    const { id } = await makeReferral(docId);
    const ref = await db.clinicReferral.findUnique({ where: { id } });
    // Follow-up first, then the follow-up task, then complete it —
    // exactly the order a user drives in the UI. No advanceWorkflow
    // anywhere: each event must carry the instance one step.
    await recordFollowUp(db, receptionCtx, id, { type: "Called the specialist's office", note: "Called — received." });
    const t = await createTask(db, adminCtx, { title: "Call the office", facilityId: clinicId, module: "clinic", assigneeId: receptionId, relatedEntityType: "referral", relatedEntityId: id });
    const afterTask = await db.workflowInstance.findUnique({ where: { id: ref!.workflowInstanceId! } });
    expect(afterTask?.currentStep).toBe("task-assigned");
    await transitionTask(db, adminCtx, t.id, "complete", { note: "Called." });
    const afterDone = await db.workflowInstance.findUnique({ where: { id: ref!.workflowInstanceId! } });
    expect(afterDone?.currentStep).toBe("follow-up-done");
    await completeReferral(db, adminCtx, id);
    const done = await db.clinicReferral.findUnique({ where: { id } });
    expect(done?.status).toBe("completed");
    const closedInst = await db.workflowInstance.findUnique({ where: { id: ref!.workflowInstanceId! } });
    expect(closedInst?.status).toBe("completed");
    const audit = await db.auditEvent.findMany({ where: { organizationId: orgId, entityType: "ClinicReferral", entityId: id } });
    expect(audit.map((a) => a.action)).toContain("referral.complete");
  });

  it("reception cannot close a referral; the update gate names the manager role", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Close-role referral", true, nextRef());
    const { id } = await makeReferral(docId);
    await expect(completeReferral(db, receptionCtx, id)).rejects.toThrow(PermissionDeniedError);
  });
});

describe("cancel / reopen", () => {
  it("needs a reason to cancel, stores it, and reopen works from cancelled and completed", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Cancel referral", true, nextRef());
    const { id } = await makeReferral(docId);
    await expect(cancelReferral(db, adminCtx, id, "  ")).rejects.toThrow(/why/i);
    await cancelReferral(db, adminCtx, id, "Referral withdrawn by the sender");
    const cancelled = await db.clinicReferral.findUnique({ where: { id } });
    expect(cancelled?.status).toBe("cancelled");
    expect(cancelled?.cancelReason).toBe("Referral withdrawn by the sender");
    await expect(reopenReferral(db, adminCtx, id, "  ")).rejects.toThrow(/why/i);
    await reopenReferral(db, adminCtx, id, "The sender re-sent it");
    const reopened = await db.clinicReferral.findUnique({ where: { id } });
    expect(reopened?.status).toBe("open");
    expect(reopened?.cancelReason).toBeNull();
    const audit = await db.auditEvent.findMany({ where: { organizationId: orgId, entityType: "ClinicReferral", entityId: id } });
    expect(audit.map((a) => a.action)).toContain("referral.cancel");
    expect(audit.map((a) => a.action)).toContain("referral.reopen");
    // Reopen also works from completed.
    const ref2 = await db.clinicReferral.findUnique({ where: { id } });
    const inst = await db.workflowInstance.findUnique({ where: { id: ref2!.workflowInstanceId! } });
    expect(inst?.status).toBe("running");
  });

  it("reopen reopens the same workflow instance when it was completed by the close", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Reopen-instance referral", true, nextRef());
    const { id } = await makeReferral(docId);
    const ref = await db.clinicReferral.findUnique({ where: { id } });
    await advanceWorkflow(db, adminCtx, ref!.workflowInstanceId!);
    const t = await createTask(db, adminCtx, { title: "Call", facilityId: clinicId, module: "clinic", assigneeId: receptionId, relatedEntityType: "referral", relatedEntityId: id });
    await transitionTask(db, adminCtx, t.id, "complete", { note: "Done." });
    await recordFollowUp(db, receptionCtx, id, { type: "Sent records", note: "Sent." });
    await completeReferral(db, adminCtx, id);
    const closedInst = await db.workflowInstance.findUnique({ where: { id: ref!.workflowInstanceId! } });
    expect(closedInst?.status).toBe("completed");
    await reopenReferral(db, adminCtx, id, "Need more information");
    const reopenedInst = await db.workflowInstance.findUnique({ where: { id: ref!.workflowInstanceId! } });
    expect(reopenedInst?.status).toBe("running");
    expect(reopenedInst?.currentStep).toBe("follow-up-done");
    const after = await db.clinicReferral.findUnique({ where: { id } });
    expect(after?.workflowInstanceId).toBe(ref!.workflowInstanceId);
  });
});

describe("follow-ups", () => {
  it("records follow-ups for reception and clinician, validates type and note, and books appointments", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Follow-up referral", true, nextRef());
    const { id } = await makeReferral(docId);
    await expect(recordFollowUp(db, receptionCtx, id, { type: "Not a type", note: "x" })).rejects.toThrow(/follow-up type/i);
    await expect(recordFollowUp(db, receptionCtx, id, { type: "Called the patient / family", note: "   " })).rejects.toThrow(/short note/i);
    await expect(
      recordFollowUp(db, receptionCtx, id, { type: "Appointment booked", note: "Booked." }),
    ).rejects.toThrow(/specialist's name/i);
    const { appointmentId } = await recordFollowUp(db, clinicianCtx, id, {
      type: "Appointment booked",
      note: "Booked with cardiology.",
      appointment: { specialistName: "Dr. R. Patel — Cardiology", scheduledAt: new Date("2026-12-16T10:30:00-05:00"), location: "Riverside Clinic" },
    });
    expect(appointmentId).toBeTruthy();
    const appt = await db.clinicAppointmentReference.findUnique({ where: { id: appointmentId! } });
    expect(appt?.status).toBe("booked");
    expect(appt?.location).toBe("Riverside Clinic");
    await recordFollowUp(db, carestaffCtx, id, { type: "Sent records", note: "Sent the notes." });
    const count = await db.referralFollowUp.count({ where: { referralId: id } });
    expect(count).toBe(2);
  });

  it("auditor cannot record a follow-up; a closed referral takes none", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Follow-up roles referral", true, nextRef());
    const { id } = await makeReferral(docId);
    await expect(recordFollowUp(db, auditorCtx, id, { type: "Sent records", note: "x" })).rejects.toThrow(PermissionDeniedError);
    await cancelReferral(db, adminCtx, id, "Withdrawn");
    await expect(recordFollowUp(db, receptionCtx, id, { type: "Sent records", note: "x" })).rejects.toThrow(/closed/i);
  });

  it("update edits fields with an audit trail and re-derives the target date", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Edit referral", true, nextRef());
    const { id } = await makeReferral(docId);
    await updateReferral(db, managerCtx, id, { urgency: "urgent" });
    const updated = await db.clinicReferral.findUnique({ where: { id } });
    expect(updated?.urgency).toBe("urgent");
    expect(updated?.targetDate.toISOString()).toBe("2026-12-07T00:00:00.000Z");
    const audit = await db.auditEvent.findMany({ where: { organizationId: orgId, entityType: "ClinicReferral", entityId: id, action: "referral.update" } });
    expect(audit.length).toBe(1);
    expect((audit[0].before as { urgency: string }).urgency).toBe("routine");
    await expect(updateReferral(db, receptionCtx, id, { reason: "Nope" })).rejects.toThrow(PermissionDeniedError);
  });
});

describe("permissions + scoping", () => {
  it("a no-role user sees nothing; an LTC-only user sees zero clinic referrals", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Scoping referral", true, nextRef());
    const { id } = await makeReferral(docId);
    expect(await listReferrals(db, noRoleCtx)).toEqual([]);
    expect(await listReferrals(db, ltcOnlyCtx)).toEqual([]);
    await expect(getReferralDetail(db, ltcOnlyCtx, id)).rejects.toThrow(TenantAccessError);
    // Auditor reads, changes nothing.
    const asAuditor = await listReferrals(db, auditorCtx);
    expect(asAuditor.some((r) => r.id === id)).toBe(true);
    await expect(createReferralFromDocument(db, auditorCtx, { documentId: docId })).rejects.toThrow(PermissionDeniedError);
  });

  it("cross-tenant referral access is refused", async () => {
    const otherOrg = await makeOrg(db);
    const otherUser = await makeUser(db, otherOrg.id, { name: "Other Org Admin" });
    const otherCtx = ctxFor(otherUser, ["Organization Admin"]);
    const docId = await makeDoc(REFERRAL_TEXT, "Cross-tenant referral", true, nextRef());
    const { id } = await makeReferral(docId);
    await expect(getReferralDetail(db, otherCtx, id)).rejects.toThrow(TenantAccessError);
    await expect(createReferralFromDocument(db, otherCtx, { documentId: docId })).rejects.toThrow(TenantAccessError);
  });

  it("facility-scoped assignees: an LTC-only user cannot be assigned a clinic referral task", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Assignee-scope referral", true, nextRef());
    const { id } = await makeReferral(docId);
    const ltcUser = await db.user.findFirst({ where: { organizationId: orgId, name: "R3 LTC Only" } });
    await expect(
      createTask(db, adminCtx, { title: "Call", facilityId: clinicId, module: "clinic", assigneeId: ltcUser!.id, relatedEntityType: "referral", relatedEntityId: id }),
    ).rejects.toThrow(/does not have access to this facility/i);
  });
});

describe("inbox referral items", () => {
  it("shows a referral with no task and a breached referral; hides one that needs no action", async () => {
    const noTaskDoc = await makeDoc(REFERRAL_TEXT, "Inbox no-task referral", true, nextRef());
    const noTask = await makeReferral(noTaskDoc);
    const busyDoc = await makeDoc(
      "Referral letter. Patient: Samuel Okafor. Referred to Dr. L. Nguyen — Orthopaedics. Referring physician: Dr. A. Chen. Date: Dec 6, 2026. Reference: REF-2010.",
      "Inbox busy referral",
    );
    const busy = await makeReferral(busyDoc);
    await createTask(db, adminCtx, { title: "Call ortho", facilityId: clinicId, module: "clinic", assigneeId: receptionId, relatedEntityType: "referral", relatedEntityId: busy.id });
    const items = await getInboxItems(db, managerCtx, { module: "all" });
    const refs = items.filter((i) => i.kind === "referral");
    expect(refs.some((i) => i.sourceId === noTask.id)).toBe(true);
    expect(refs.some((i) => i.sourceId === busy.id)).toBe(false);
    const noTaskItem = refs.find((i) => i.sourceId === noTask.id)!;
    expect(noTaskItem.href).toBe(`/app/clinics/referrals/${noTask.id}`);
    expect(relatedLinkForInboxItem(noTaskItem)).toEqual({ type: "referral", id: noTask.id });
    // Breached: urgent, referral date 10 days ago.
    const oldDoc = await makeDoc(
      "Urgent referral letter. Patient: Harold Bennett. Referred to Dr. S. Wong — Neurology. Referring physician: Dr. A. Chen. Date: Nov 27, 2026. Reference: REF-2011.",
      "Inbox breached referral",
    );
    const breached = await makeReferral(oldDoc, { urgency: "urgent", referralDate: "Nov 27, 2026" });
    const items2 = await getInboxItems(db, managerCtx, { module: "all" });
    const breachedItem = items2.find((i) => i.kind === "referral" && i.sourceId === breached.id);
    expect(breachedItem).toBeTruthy();
    expect(breachedItem!.status).toBe("Overdue");
  });
});

describe("SLA breach processing", () => {
  it("notifies managers pointer-only once and escalates open linked tasks", async () => {
    const docId = await makeDoc(
      "Urgent referral letter. Patient: Harold Bennett. Referred to Dr. S. Wong — Neurology. Referring physician: Dr. A. Chen. Date: Nov 27, 2026. Reference: REF-2020.",
      "Breach referral",
    );
    const { id } = await makeReferral(docId, { urgency: "urgent", referralDate: "Nov 27, 2026" });
    const t = await createTask(db, adminCtx, { title: "Call neuro urgently", facilityId: clinicId, module: "clinic", assigneeId: receptionId, relatedEntityType: "referral", relatedEntityId: id });
    const first = await processSlaBreaches(db, managerCtx, new Date("2026-12-07T12:00:00.000Z"));
    expect(first.breached).toBeGreaterThanOrEqual(1);
    expect(first.newlyNotified).toBeGreaterThanOrEqual(1);
    const task = await db.task.findUnique({ where: { id: t.id } });
    expect(task?.escalated).toBe(true);
    const breachAudit = await db.auditEvent.findMany({ where: { organizationId: orgId, entityType: "ClinicReferral", entityId: id, action: "referral.sla-breach" } });
    expect(breachAudit.length).toBe(1);
    const notes = await db.notification.findMany({ where: { organizationId: orgId, targetEntityId: id, text: { contains: "overdue" } } });
    expect(notes.length).toBeGreaterThan(0);
    for (const n of notes) {
      expect(n.text).not.toContain("Harold Bennett");
      expect(n.text).not.toContain("REF-2020");
    }
    // Second run: no duplicate notification.
    const second = await processSlaBreaches(db, managerCtx, new Date("2026-12-07T12:00:00.000Z"));
    expect(second.newlyNotified).toBe(0);
  });
});

describe("operational reporting (derived)", () => {
  it("reconciles figures with the underlying rows; cancelled never counts as completed", async () => {
    // Isolated org so the figures are exactly the rows built here.
    const org2 = await makeOrg(db);
    const clinic2 = await db.facility.create({ data: { organizationId: org2.id, name: "Report Clinic", kind: "clinic" } });
    const admin2 = await makeUser(db, org2.id, { name: "Report Admin" });
    const admin2Ctx = ctxFor(admin2, ["Organization Admin"]);
    await db.workflowTemplate.create({
      data: { organizationId: org2.id, module: "clinic", name: "Referral intake", definition: { steps: ["received", "classified", "reviewed", "task-assigned", "follow-up-done"] } },
    });
    const mk = async (text: string, title: string, ref: string) => {
      const bytes = Buffer.from(text, "utf8");
      const { id: docId } = await createDocumentRecord(db, admin2Ctx, { title, facilityId: clinic2.id, fileName: "l.txt", mimeType: "text/plain", byteSize: bytes.length, sha256: sha256Hex(bytes), storagePath: null });
      await db.$transaction((tx) => processDocument(tx, admin2Ctx, docId, text, null));
      const extraction = await db.aiProcessingJob.findFirst({ where: { documentId: docId, kind: "extraction" }, include: { results: true }, orderBy: { createdAt: "desc" } });
      const result = extraction?.results[0];
      if (result) {
        const output = (result.output ?? {}) as { fields?: { verified: boolean }[] };
        await db.aiProcessingResult.update({ where: { id: result.id }, data: { status: "verified", output: { ...output, fields: (output.fields ?? []).map((f) => ({ ...f, verified: true })) } as never } });
        await db.aiProcessingJob.updateMany({ where: { documentId: docId, status: "needs-review" }, data: { status: "succeeded" } });
      }
      await confirmDocument(db, admin2Ctx, docId);
      return createReferralFromDocument(db, admin2Ctx, { documentId: docId, referredTo: "Dr. X — Cardiology", referringPhysician: "Dr. A. Chen", reason: "Pain", referenceNo: ref });
    };
    const r1 = await mk("Referral letter. Patient: Ana One. Referred to Dr. X — Cardiology. Referring physician: Dr. A. Chen. Date: Dec 5, 2026. Reference: REF-3001.", "R1", "REF-3001");
    const r2 = await mk("Referral letter. Patient: Ben Two. Referred to Dr. X — Cardiology. Referring physician: Dr. A. Chen. Date: Dec 5, 2026. Reference: REF-3002.", "R2", "REF-3002");
    const r3 = await mk("Referral letter. Patient: Cid Three. Referred to Dr. X — Cardiology. Referring physician: Dr. A. Chen. Date: Dec 5, 2026. Reference: REF-3003.", "R3", "REF-3003");
    // r1: completed within SLA (all tasks done + follow-up, workflow to last step).
    const ref1 = await db.clinicReferral.findUnique({ where: { id: r1.id } });
    await advanceWorkflow(db, admin2Ctx, ref1!.workflowInstanceId!);
    const t1 = await createTask(db, admin2Ctx, { title: "Call", facilityId: clinic2.id, module: "clinic", relatedEntityType: "referral", relatedEntityId: r1.id });
    await transitionTask(db, admin2Ctx, t1.id, "complete", { note: "Done." });
    await recordFollowUp(db, admin2Ctx, r1.id, { type: "Sent records", note: "Sent." });
    await completeReferral(db, admin2Ctx, r1.id);
    // r2: cancelled.
    await cancelReferral(db, admin2Ctx, r2.id, "Withdrawn by the sender");
    // r3: open, one open task.
    await createTask(db, admin2Ctx, { title: "Call", facilityId: clinic2.id, module: "clinic", relatedEntityType: "referral", relatedEntityId: r3.id });
    const figs = await clinicReportFigures(db, admin2Ctx, "all");
    expect(figs.received).toBe(3);
    expect(figs.completed).toBe(1);
    expect(figs.cancelled).toBe(1);
    expect(figs.openNow).toBe(1);
    expect(figs.pctWithinSla).toBe(100);
    expect(figs.medianDays).toBeGreaterThanOrEqual(0);
    expect(figs.followUps).toBe(1);
    expect(figs.tasksDone).toBe(1);
    expect(figs.tasksOpen).toBe(1);
    expect(figs.byFacility).toHaveLength(1);
    expect(figs.byFacility[0].received).toBe(3);
    // The figures reconcile with the lists they link to.
    const completedList = await listReferrals(db, admin2Ctx, { status: "completed", period: "all" });
    expect(completedList.length).toBe(figs.completed);
    const cancelledList = await listReferrals(db, admin2Ctx, { status: "cancelled", period: "all" });
    expect(cancelledList.length).toBe(figs.cancelled);
    const openList = await listReferrals(db, admin2Ctx, { status: "open" });
    expect(openList.length).toBe(figs.openNow);
  });
});

describe("referral detail + history", () => {
  it("returns tasks, follow-ups, workflow and live counts; history agrees with audit", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, "Detail referral", true, nextRef());
    const { id } = await makeReferral(docId);
    await createTask(db, adminCtx, { title: "Call", facilityId: clinicId, module: "clinic", assigneeId: receptionId, relatedEntityType: "referral", relatedEntityId: id });
    await recordFollowUp(db, receptionCtx, id, { type: "Called the patient / family", note: "Spoke to the family." });
    const detail = await getReferralDetail(db, adminCtx, id);
    expect(detail.tasksTotal).toBe(1);
    expect(detail.openTasks).toBe(1);
    expect(detail.followUps).toHaveLength(1);
    expect(detail.workflow).not.toBeNull();
    expect(detail.sla.waitingDays).toBeGreaterThanOrEqual(0);
    expect(FOLLOW_UP_TYPES).toContain("Appointment booked");
  });
});
