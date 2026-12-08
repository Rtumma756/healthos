// HealthOS Voice tests (Phase 5 Track B) — scripted call end to
// end, draft review (confirm once / reject / correct), consent
// refusal, warm transfer with briefing, LTC message review queue,
// emergency protocol, duplicate webhook delivery, permissions +
// facility scoping, reporting figures. Runs against
// TEST_DATABASE_URL with a throwaway org.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor } from "./helpers";
import {
  getVoiceCallDetail,
  ingestProviderEvent,
  listVoiceCalls,
  listVoiceCallsNeedingReview,
  recordVoiceMessage,
  reviewVoiceDraft,
  startSimulatedCall,
  transferVoiceCall,
  voiceReportFigures,
} from "../src/lib/services/voice";
import { getInboxItems } from "../src/lib/services/inbox";
import { verifyAuditChain } from "../src/lib/audit";
import { PermissionDeniedError } from "../src/lib/permissions";
import { TenantAccessError } from "../src/lib/access";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let clinicId: string;
let ltcId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let managerCtx: ReturnType<typeof ctxFor>;
let clinicianCtx: ReturnType<typeof ctxFor>;
let receptionCtx: ReturnType<typeof ctxFor>;
let auditorCtx: ReturnType<typeof ctxFor>;
let ltcOnlyCtx: ReturnType<typeof ctxFor>;
let noRoleCtx: ReturnType<typeof ctxFor>;
let managerId: string;
let clinicAgentId: string;
let ltcAgentId: string;

async function makeAgent(facilityId: string, purpose: string, name: string, e164Number: string): Promise<string> {
  const agent = await db.voiceAgent.create({
    data: { organizationId: orgId, facilityId, name, purpose, status: "active", disclosureScriptVersion: "v1" },
  });
  await db.voicePhoneNumber.create({
    data: { organizationId: orgId, facilityId, voiceAgentId: agent.id, e164Number, status: "active" },
  });
  return agent.id;
}

async function start(scenarioId: string, facilityId: string, ctx = adminCtx) {
  return startSimulatedCall(db, ctx, { scenarioId, facilityId });
}

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const clinic = await db.facility.create({ data: { organizationId: orgId, name: "V5 Clinic", kind: "clinic" } });
  clinicId = clinic.id;
  const ltc = await db.facility.create({ data: { organizationId: orgId, name: "V5 LTC", kind: "ltc" } });
  ltcId = ltc.id;
  const admin = await makeUser(db, orgId, { name: "V5 Admin", role: "Organization Admin" });
  const manager = await makeUser(db, orgId, { name: "V5 Manager", role: "Facility Manager" });
  const clinician = await makeUser(db, orgId, { name: "V5 Clinician", role: "Clinician" });
  const reception = await makeUser(db, orgId, { name: "V5 Reception", role: "Reception" });
  const auditor = await makeUser(db, orgId, { name: "V5 Auditor", role: "Auditor" });
  const ltcOnly = await makeUser(db, orgId, { name: "V5 LTC Only", role: "Care Staff" });
  const noRole = await makeUser(db, orgId, { name: "V5 No Role" });
  managerId = manager.id;
  for (const u of [manager, clinician, reception, auditor]) {
    await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: u.id, facilityId: clinic.id } });
    await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: u.id, facilityId: ltc.id } });
  }
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: ltcOnly.id, facilityId: ltc.id } });
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  managerCtx = ctxFor(manager, ["Facility Manager"]);
  clinicianCtx = ctxFor(clinician, ["Clinician"]);
  receptionCtx = ctxFor(reception, ["Reception"]);
  auditorCtx = ctxFor(auditor, ["Auditor"]);
  ltcOnlyCtx = ctxFor(ltcOnly, ["Care Staff"]);
  noRoleCtx = ctxFor(noRole, []);
  clinicAgentId = await makeAgent(clinicId, "clinic_inbound", "V5 Front Desk", "+1-416-555-0101");
  await makeAgent(clinicId, "outbound_qualification", "V5 Callback Desk", "+1-416-555-0103");
  ltcAgentId = await makeAgent(ltcId, "ltc_staff", "V5 Care Line", "+1-416-555-0102");
});

afterAll(async () => {
  await db.$disconnect();
});

describe("scripted inbound call end to end", () => {
  it("plays the disclosure, records per-type consents, transcribes, drafts and summarises — nothing filed yet", async () => {
    const { callId, status } = await start("clinic-inbound-new-patient", clinicId);
    // B-2: the call is filed for human review, so it is created in a
    // reviewable (non-terminal) state — not completed — until the
    // draft is reviewed.
    expect(status).toBe("in_progress");
    const call = await db.voiceCall.findUnique({ where: { id: callId }, include: { transcripts: true, consents: true, extractedData: true, outcomes: true, recordings: true } });
    expect(call?.simulated).toBe(true);
    expect(call?.voiceAgentId).toBe(clinicAgentId);
    expect(call?.transcripts).toHaveLength(6);
    expect(call?.transcripts[0].text).toContain("You're speaking with an AI assistant");
    expect(call?.transcripts.some((t) => (t.confidence ?? 1) < 0.9)).toBe(true);
    expect(call?.consents).toHaveLength(4);
    expect(call?.consents.find((c) => c.consentType === "record")?.value).toBe("granted");
    expect(call?.consents.find((c) => c.consentType === "record")?.disclosureVersion).toBe("v1");
    expect(call?.recordings).toHaveLength(1);
    expect(call?.recordings[0].storageReference).toMatch(/^simulated:\/\//);
    expect(call?.outcomes).toHaveLength(1);
    const outcome = call!.outcomes[0];
    expect(outcome.intent).toBe("new_patient_enquiry");
    expect(outcome.reviewDecision).toBeNull();
    const summary = outcome.summary as { caller?: string; reason?: string; actionStillNeeded?: string };
    expect(summary.caller).toContain("Priya Sharma");
    expect(summary.reason).toContain("new patient");
    expect(summary.actionStillNeeded).toContain("Call the caller back");
    const fields = Object.fromEntries(call!.extractedData.map((f) => [f.fieldName, f.fieldValue]));
    expect(fields.caller_name).toContain("Priya Sharma");
    expect(fields.preferred_time).toContain("Tuesday");
    const audit = await db.auditEvent.findMany({ where: { entityType: "VoiceCall", entityId: callId } });
    expect(audit.map((a) => a.action)).toContain("voice.call-started");
    expect(audit.map((a) => a.action)).toContain("voice.consent-recorded");
    expect(audit.map((a) => a.action)).toContain("voice.extraction-drafted");
    const chain = await verifyAuditChain(db, orgId);
    expect(chain.ok).toBe(true);
  });

  it("confirm creates exactly one task; a second confirm returns the same task and creates nothing", async () => {
    const { callId } = await start("clinic-inbound-new-patient", clinicId);
    const first = await reviewVoiceDraft(db, managerCtx, callId, "confirmed");
    expect(first.taskId).not.toBeNull();
    // B-2: confirming the draft finishes the call.
    expect((await db.voiceCall.findUnique({ where: { id: callId } }))?.status).toBe("completed");
    const tasks = await db.task.findMany({ where: { organizationId: orgId, relatedEntityType: "voice-call", relatedEntityId: callId } });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toContain("Priya Sharma");
    const links = await db.voiceActionLink.findMany({ where: { voiceCallId: callId } });
    expect(links).toHaveLength(1);
    expect(links[0].idempotencyKey).toBe(`${callId}:create_task`);
    const second = await reviewVoiceDraft(db, managerCtx, callId, "confirmed");
    expect(second.taskId).toBe(first.taskId);
    expect(await db.task.count({ where: { organizationId: orgId, relatedEntityType: "voice-call", relatedEntityId: callId } })).toBe(1);
    const detail = await getVoiceCallDetail(db, adminCtx, callId);
    expect(detail.outcome?.reviewDecision).toBe("confirmed");
    expect(detail.linkedTasks).toHaveLength(1);
    // A reviewed draft cannot be re-reviewed under a different decision.
    await expect(reviewVoiceDraft(db, managerCtx, callId, "rejected", { reason: "Changed my mind" })).rejects.toThrow("already been reviewed");
  });

  it("correct applies corrections first, then confirms; reject requires a reason, creates nothing, and closes the call", async () => {
    const { callId } = await start("clinic-inbound-new-patient", clinicId);
    const corrected = await reviewVoiceDraft(db, adminCtx, callId, "corrected", { corrections: { preferred_time: "Wednesday morning" } });
    expect(corrected.taskId).not.toBeNull();
    const field = await db.voiceExtractedData.findFirst({ where: { voiceCallId: callId, fieldName: "preferred_time" } });
    expect(field?.fieldValue).toBe("Wednesday morning");
    expect(field?.status).toBe("corrected");

    const { callId: rejectId } = await start("clinic-inbound-new-patient", clinicId);
    await expect(reviewVoiceDraft(db, managerCtx, rejectId, "rejected")).rejects.toThrow("Give a reason");
    const rejected = await reviewVoiceDraft(db, managerCtx, rejectId, "rejected", { reason: "Caller rang back on the main line instead." });
    expect(rejected.taskId).toBeNull();
    expect(await db.task.count({ where: { organizationId: orgId, relatedEntityType: "voice-call", relatedEntityId: rejectId } })).toBe(0);
    const call = await db.voiceCall.findUnique({ where: { id: rejectId } });
    expect(call?.status).toBe("rejected_after_review");
  });
});

describe("consent refusal", () => {
  it("retains no transcript, extraction, outcome, or recording — the caller is transferred instead", async () => {
    const { callId, status } = await start("inbound-consent-refused", clinicId);
    expect(status).toBe("transferred");
    const call = await db.voiceCall.findUnique({
      where: { id: callId },
      include: { transcripts: true, extractedData: true, outcomes: true, recordings: true, consents: true },
    });
    expect(call?.transcripts).toHaveLength(0);
    expect(call?.extractedData).toHaveLength(0);
    expect(call?.outcomes).toHaveLength(0);
    expect(call?.recordings).toHaveLength(0);
    expect(call?.consents.find((c) => c.consentType === "record")?.value).toBe("refused");
    expect(call?.transcriptionStatus).toBe("refused");
    await expect(reviewVoiceDraft(db, managerCtx, callId, "confirmed")).rejects.toThrow("no draft to review");
  });
});

describe("transfer", () => {
  it("warm transfer records the human briefing on the audit event and refuses a completed call", async () => {
    // B-2: a scripted call whose draft waits for review is created
    // in_progress (reviewable, transferable) — transfer is exercised
    // on the real path the UI takes, not on a hand-built row.
    const { callId, status } = await start("clinic-inbound-new-patient", clinicId);
    expect(status).toBe("in_progress");
    const result = await transferVoiceCall(db, managerCtx, callId, { type: "warm", target: "Reception desk" });
    expect(result.status).toBe("transferred");
    const audit = await db.auditEvent.findFirst({ where: { entityType: "VoiceCall", entityId: callId, action: "voice.transfer" } });
    expect(audit).not.toBeNull();
    const after = audit!.after as { briefing?: { caller?: string; reason?: string; transcriptSoFar?: string[]; facility?: string } };
    expect(after.briefing?.caller).toContain("Priya Sharma");
    expect((after.briefing?.transcriptSoFar ?? []).join(" ")).toContain("new patient");
    expect(after.briefing?.facility).toBe("V5 Clinic");
    // The transferred call shows its briefing on the detail page.
    const detail = await getVoiceCallDetail(db, adminCtx, callId);
    expect(detail.call.status).toBe("transferred");
    expect((detail.transferBriefing as { caller?: string } | null)?.caller).toContain("Priya Sharma");
    // A second transfer is refused: the call is already transferred.
    await expect(transferVoiceCall(db, managerCtx, callId, { type: "cold", target: "Nurse" })).rejects.toThrow("cannot be transferred now");
    // A completed call cannot be transferred either: review the draft
    // first (which closes the call as completed), then transfer.
    const { callId: doneId } = await start("clinic-inbound-new-patient", clinicId);
    await reviewVoiceDraft(db, managerCtx, doneId, "confirmed");
    expect((await db.voiceCall.findUnique({ where: { id: doneId } }))?.status).toBe("completed");
    await expect(transferVoiceCall(db, managerCtx, doneId, { type: "warm", target: "Reception desk" })).rejects.toThrow("cannot be transferred now");
  });
});

describe("LTC staff message + review queue", () => {
  it("an unreviewed draft appears in the voice review queue and in the inbox; a recorded voice message does the same", async () => {
    const { callId } = await start("ltc-staff-message", ltcId);
    const queue = await listVoiceCallsNeedingReview(db, managerCtx);
    expect(queue.some((c) => c.id === callId)).toBe(true);
    const items = await getInboxItems(db, managerCtx, { kind: "voice" });
    expect(items.some((i) => i.sourceId === callId)).toBe(true);
    const item = items.find((i) => i.sourceId === callId)!;
    expect(item.title).toContain("Sofia Marino");
    const { callId: msgId } = await recordVoiceMessage(db, clinicianCtx, {
      facilityId: ltcId,
      callerName: "Night nurse (simulated)",
      transcriptText: "Harold Bennett's evening check is done. Please move his morning medication review to 9 o'clock.",
    });
    const detail = await getVoiceCallDetail(db, adminCtx, msgId);
    expect(detail.call.direction).toBe("message");
    expect(detail.outcome?.reviewDecision).toBeNull();
    expect((await listVoiceCallsNeedingReview(db, managerCtx)).some((c) => c.id === msgId)).toBe(true);
    // Confirming the staff message closes the queue item and the inbox item.
    await reviewVoiceDraft(db, managerCtx, callId, "confirmed");
    expect((await listVoiceCallsNeedingReview(db, managerCtx)).some((c) => c.id === callId)).toBe(false);
    expect((await getInboxItems(db, managerCtx, { kind: "voice" })).some((i) => i.sourceId === callId)).toBe(false);
  });
});

describe("voicemail / interrupted / no-answer", () => {
  it("auto-create a callback task so nobody is left un-called, while the draft still waits for review", async () => {
    const { callId } = await start("inbound-voicemail", clinicId);
    const tasks = await db.task.findMany({ where: { organizationId: orgId, relatedEntityType: "voice-call", relatedEntityId: callId } });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toContain("George Aldis");
    const links = await db.voiceActionLink.findMany({ where: { voiceCallId: callId } });
    expect(links).toHaveLength(1);
    expect(links[0].actionType).toBe("schedule_callback");
    // The draft is still unreviewed — the callback task is a system
    // action, not a draft-derived one.
    expect((await listVoiceCallsNeedingReview(db, managerCtx)).some((c) => c.id === callId)).toBe(true);
    const { callId: droppedId } = await start("inbound-interrupted", clinicId);
    expect(await db.task.count({ where: { organizationId: orgId, relatedEntityType: "voice-call", relatedEntityId: droppedId } })).toBe(1);
    const { callId: noAnswerId } = await start("outbound-callback-no-answer", clinicId);
    expect(await db.task.count({ where: { organizationId: orgId, relatedEntityType: "voice-call", relatedEntityId: noAnswerId } })).toBe(1);
  });
});

describe("emergency protocol", () => {
  it("flags the phrase, transfers, notifies the supervisor immediately, and creates an urgent task due now", async () => {
    const before = Date.now();
    const { callId, status } = await start("inbound-emergency", clinicId);
    expect(status).toBe("transferred");
    const call = await db.voiceCall.findUnique({ where: { id: callId } });
    expect(call?.disposition).toContain("emergency phrase");
    const tasks = await db.task.findMany({ where: { organizationId: orgId, relatedEntityType: "voice-call", relatedEntityId: callId } });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].priority).toBe("urgent");
    expect(tasks[0].assigneeId).toBe(managerId);
    expect(tasks[0].dueAt!.getTime()).toBeGreaterThanOrEqual(before - 5000);
    expect(tasks[0].dueAt!.getTime()).toBeLessThanOrEqual(Date.now() + 5000);
    const notes = await db.notification.findMany({ where: { organizationId: orgId, userId: managerId, targetEntityId: callId } });
    expect(notes).toHaveLength(1);
    expect(notes[0].text).toContain("emergency");
    expect(notes[0].text).not.toContain("I can't breathe");
    const audit = await db.auditEvent.findMany({ where: { entityType: "VoiceCall", entityId: callId }, orderBy: { createdAt: "asc" } });
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(["voice.emergency-detected", "voice.transfer"]),
    );
    // Confirming the draft afterwards returns the existing supervisor
    // task instead of creating a second one.
    const confirmed = await reviewVoiceDraft(db, managerCtx, callId, "confirmed");
    expect(confirmed.taskId).toBe(tasks[0].id);
    expect(await db.task.count({ where: { organizationId: orgId, relatedEntityType: "voice-call", relatedEntityId: callId } })).toBe(1);
  });
});

describe("duplicate webhook delivery", () => {
  it("a re-delivered provider event is stored as duplicate and never creates a second call, task, or lead", async () => {
    const { callId } = await start("clinic-inbound-new-patient", clinicId);
    const call = await db.voiceCall.findUnique({ where: { id: callId } });
    const eventId = `${call!.providerCallId}:started`;
    const first = await ingestProviderEvent(db, adminCtx, { providerEventId: eventId, eventType: "call.started", voiceCallId: callId, facilityId: clinicId });
    expect(first.duplicate).toBe(true);
    const second = await ingestProviderEvent(db, adminCtx, { providerEventId: eventId, eventType: "call.started", voiceCallId: callId, facilityId: clinicId });
    expect(second.duplicate).toBe(true);
    expect(second.eventId).toBe(first.eventId);
    expect(await db.voiceProviderEvent.count({ where: { providerId: "simulated", providerEventId: eventId } })).toBe(1);
    expect(await db.voiceCall.count({ where: { organizationId: orgId, providerCallId: call!.providerCallId } })).toBe(1);
    // An unverifiable event is rejected, never processed.
    await expect(
      ingestProviderEvent(db, adminCtx, { providerEventId: "", eventType: "", facilityId: clinicId }),
    ).rejects.toThrow("cannot be authenticated");
  });
});

describe("permissions + scoping", () => {
  it("Clinician and Care Staff can start a call but cannot review or transfer; Reception can read but cannot start", async () => {
    const { callId } = await start("clinic-inbound-new-patient", clinicId, clinicianCtx);
    expect(callId).toBeTruthy();
    await expect(reviewVoiceDraft(db, clinicianCtx, callId, "confirmed")).rejects.toThrow(PermissionDeniedError);
    await expect(transferVoiceCall(db, clinicianCtx, callId, { type: "warm", target: "Reception" })).rejects.toThrow(PermissionDeniedError);
    await expect(start("clinic-inbound-new-patient", clinicId, receptionCtx)).rejects.toThrow(PermissionDeniedError);
    expect((await listVoiceCalls(db, receptionCtx, {})).length).toBeGreaterThanOrEqual(1);
    expect((await listVoiceCalls(db, auditorCtx, {})).length).toBeGreaterThanOrEqual(1);
    await expect(start("clinic-inbound-new-patient", clinicId, auditorCtx)).rejects.toThrow(PermissionDeniedError);
  });

  it("an LTC-only user sees only Maple Grove calls — never a Riverside one", async () => {
    const { callId } = await start("clinic-inbound-new-patient", clinicId);
    const visible = await listVoiceCalls(db, ltcOnlyCtx, {});
    expect(visible.length).toBeGreaterThanOrEqual(1);
    expect(visible.every((c) => c.facilityId === ltcId)).toBe(true);
    expect(visible.some((c) => c.id === callId)).toBe(false);
    expect((await listVoiceCallsNeedingReview(db, ltcOnlyCtx)).every((c) => c.facilityId === ltcId)).toBe(true);
    expect(await listVoiceCalls(db, noRoleCtx, {})).toHaveLength(0);
  });

  it("cross-tenant access is refused", async () => {
    const otherOrg = await makeOrg(db);
    const otherUser = await makeUser(db, otherOrg.id, { name: "Other Admin", role: "Organization Admin" });
    const otherCtx = ctxFor(otherUser, ["Organization Admin"]);
    const { callId } = await start("clinic-inbound-new-patient", clinicId);
    await expect(getVoiceCallDetail(db, otherCtx, callId)).rejects.toThrow(TenantAccessError);
  });
});

describe("lists + reporting figures", () => {
  it("filters by direction, status and search, and figures reconcile with the lists", async () => {
    await start("clinic-inbound-new-patient", clinicId);
    await start("inbound-voicemail", clinicId);
    await start("ltc-staff-message", ltcId);
    const inbound = await listVoiceCalls(db, adminCtx, { direction: "inbound" });
    expect(inbound.every((c) => c.direction === "inbound")).toBe(true);
    expect(inbound.length).toBeGreaterThanOrEqual(2);
    const voicemail = await listVoiceCalls(db, adminCtx, { status: "voicemail" });
    expect(voicemail.every((c) => c.status === "voicemail")).toBe(true);
    expect(voicemail.length).toBeGreaterThanOrEqual(1);
    const searched = await listVoiceCalls(db, adminCtx, { q: "Priya" });
    expect(searched.length).toBeGreaterThanOrEqual(1);
    expect(searched.every((c) => c.callerName?.includes("Priya"))).toBe(true);
    const figures = await voiceReportFigures(db, adminCtx, "all");
    const all = await listVoiceCalls(db, adminCtx, {});
    expect(figures.completed).toBe(all.filter((c) => c.status === "completed").length);
    expect(figures.needingReview).toBe((await listVoiceCallsNeedingReview(db, adminCtx)).length);
  });
});
