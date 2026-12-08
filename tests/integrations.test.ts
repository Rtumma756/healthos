// Integration simulator tests (Phase 5 Track A) — sync happy path,
// duplicate detection (D1/D2), forced failure + retry idempotency
// (F1/F2/F3), outbound approval gate, permissions + facility /
// cross-tenant scoping, inbox sync items, pointer-only
// notifications, reporting figures. Runs against TEST_DATABASE_URL
// with a throwaway org. The simulators are module-level scripted
// state — reset before every test.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor } from "./helpers";
import {
  approveOutboundUpdate,
  armSyncFailure,
  getConnectionDetail,
  getSyncJobDetail,
  getSyncOriginForDocument,
  integrationReportFigures,
  listConnections,
  listFailedSyncJobs,
  payloadHashFor,
  rejectOutboundUpdate,
  requestOutboundUpdate,
  retrySyncJob,
  runSync,
  setConnectionEnabled,
  testConnection,
} from "../src/lib/services/integrations";
import { getInboxItems } from "../src/lib/services/inbox";
import { verifyAuditChain } from "../src/lib/audit";
import { PermissionDeniedError } from "../src/lib/permissions";
import { TenantAccessError } from "../src/lib/access";
import {
  bumpRecordVersion,
  resetNorthviewSimulator,
  northviewPayloads,
} from "../src/lib/integrations/simulators/northview";
import { resetMgcrSimulator } from "../src/lib/integrations/simulators/maple-grove";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let clinicId: string;
let ltcId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let managerCtx: ReturnType<typeof ctxFor>;
let clinicianCtx: ReturnType<typeof ctxFor>;
let auditorCtx: ReturnType<typeof ctxFor>;
let ltcOnlyCtx: ReturnType<typeof ctxFor>;
let noRoleCtx: ReturnType<typeof ctxFor>;
let managerId: string;
let nvSystemId: string;
let mgcrSystemId: string;

async function makeConnection(systemId: string, facilityId: string, name: string) {
  return db.integrationConnection.create({
    data: { organizationId: orgId, facilityId, externalSystemId: systemId, name, status: "connected", config: {} },
  });
}

async function makeReferral(referenceNo: string, patientName: string): Promise<string> {
  const doc = await db.document.create({
    data: { organizationId: orgId, facilityId: clinicId, title: `Letter ${referenceNo}`, status: "received", source: "upload", createdById: adminCtx.user.id },
  });
  const patient = await db.clinicPatientReference.create({
    data: { organizationId: orgId, facilityId: clinicId, displayName: patientName },
  });
  const ref = await db.clinicReferral.create({
    data: {
      organizationId: orgId,
      facilityId: clinicId,
      referenceNo,
      patientReferenceId: patient.id,
      documentId: doc.id,
      referredTo: "Dr. R. Patel — Cardiology",
      referringPhysician: "Dr. A. Chen",
      reason: "Chest pain on exertion",
      urgency: "routine",
      referralDate: new Date("2026-12-05T00:00:00.000Z"),
      targetDate: new Date("2026-12-19T00:00:00.000Z"),
      createdById: adminCtx.user.id,
    },
  });
  return ref.id;
}

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const clinic = await db.facility.create({ data: { organizationId: orgId, name: "I5 Clinic", kind: "clinic" } });
  clinicId = clinic.id;
  const ltc = await db.facility.create({ data: { organizationId: orgId, name: "I5 LTC", kind: "ltc" } });
  ltcId = ltc.id;
  const admin = await makeUser(db, orgId, { name: "I5 Admin", role: "Organization Admin" });
  const manager = await makeUser(db, orgId, { name: "I5 Manager", role: "Facility Manager" });
  const clinician = await makeUser(db, orgId, { name: "I5 Clinician", role: "Clinician" });
  const auditor = await makeUser(db, orgId, { name: "I5 Auditor", role: "Auditor" });
  const ltcOnly = await makeUser(db, orgId, { name: "I5 LTC Only", role: "Care Staff" });
  const noRole = await makeUser(db, orgId, { name: "I5 No Role" });
  managerId = manager.id;
  for (const u of [manager, clinician, auditor]) {
    await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: u.id, facilityId: clinic.id } });
    await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: u.id, facilityId: ltc.id } });
  }
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: ltcOnly.id, facilityId: ltc.id } });
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  managerCtx = ctxFor(manager, ["Facility Manager"]);
  clinicianCtx = ctxFor(clinician, ["Clinician"]);
  auditorCtx = ctxFor(auditor, ["Auditor"]);
  ltcOnlyCtx = ctxFor(ltcOnly, ["Care Staff"]);
  noRoleCtx = ctxFor(noRole, []);
  const nv = await db.externalSystem.create({ data: { organizationId: orgId, name: "Northview EMR (simulated)", kind: "emr", vendor: "Northview (simulated)" } });
  nvSystemId = nv.id;
  const mg = await db.externalSystem.create({ data: { organizationId: orgId, name: "Maple Grove Care Records (simulated)", kind: "ltc", vendor: "MGCR (simulated)" } });
  mgcrSystemId = mg.id;
  // The referrals the simulator's appointment payloads point at.
  await makeReferral("REF-1042", "Margaret Ellis");
  await makeReferral("REF-1044", "Samuel Okafor");
  await db.workflowTemplate.create({
    data: {
      organizationId: orgId,
      module: "clinic",
      name: "Referral intake",
      description: "test template",
      definition: { steps: ["received", "classified", "reviewed", "task-assigned", "follow-up-done"] },
    },
  });
});

beforeEach(async () => {
  resetNorthviewSimulator();
  resetMgcrSimulator();
});

afterAll(async () => {
  await db.$disconnect();
});

describe("simulator payloads (pure)", () => {
  it("exposes the 12-record clinic page and the 6-record LTC page", () => {
    expect(northviewPayloads()).toHaveLength(12);
    expect(northviewPayloads().filter((r) => r.entityType === "patient-reference")).toHaveLength(6);
    expect(northviewPayloads().filter((r) => r.entityType === "document")).toHaveLength(4);
    expect(northviewPayloads().filter((r) => r.entityType === "appointment-reference")).toHaveLength(2);
  });

  it("hashes the canonical payload, stable across key order", () => {
    expect(payloadHashFor({ b: 1, a: 2 })).toBe(payloadHashFor({ a: 2, b: 1 }));
    expect(payloadHashFor({ a: 2 })).not.toBe(payloadHashFor({ a: 3 }));
  });
});

describe("clinic sync happy path", () => {
  it("applies new patient references, delivers referral letters through the Phase 2 pipeline, and records appointments", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV happy");
    const summary = await runSync(db, adminCtx, conn.id, "full");
    expect(summary.status).toBe("succeeded");
    expect(summary.processed).toBe(12);
    expect(summary.applied).toBe(12);
    expect(summary.duplicates).toBe(0);
    expect(summary.failed).toBe(0);

    const patients = await db.clinicPatientReference.findMany({ where: { organizationId: orgId, externalId: { startsWith: "NV-P-" } } });
    expect(patients).toHaveLength(6);
    const margaret = patients.find((p) => p.externalId === "NV-P-101")!;
    expect(margaret.displayName).toBe("Margaret Ellis");
    expect(margaret.ageYears).toBe(78);
    const prov = margaret.provenance as { sourceSystem: string; syncJobId: string; payloadHash: string };
    expect(prov.sourceSystem).toBe("Northview EMR (simulated)");
    expect(prov.syncJobId).toBe(summary.jobId);
    expect(prov.payloadHash).toBe(payloadHashFor(northviewPayloads().find((r) => r.externalId === "NV-P-101")!.payload));

    // Referral letters arrive as documents and classify as referral
    // through the unchanged Phase 2 pipeline.
    const docs = await db.document.findMany({ where: { organizationId: orgId, source: "integration" }, orderBy: { title: "asc" } });
    expect(docs.length).toBeGreaterThanOrEqual(4);
    const letter = docs.find((d) => d.externalId === "NV-REF-1042")!;
    expect(letter.classification).toBe("referral");
    const origin = await getSyncOriginForDocument(db, letter.id);
    expect(origin?.systemName).toBe("Northview EMR (simulated)");
    expect(origin?.jobId).toBe(summary.jobId);

    const appts = await db.clinicAppointmentReference.findMany({ where: { organizationId: orgId }, orderBy: { scheduledAt: "asc" } });
    expect(appts.map((a) => a.specialistName)).toContain("Dr. R. Patel — Cardiology");
    expect(appts.map((a) => a.specialistName)).toContain("Dr. L. Nguyen — Orthopaedics");

    const job = await db.integrationSyncJob.findUnique({ where: { id: summary.jobId } });
    expect(job?.status).toBe("succeeded");
    const ledger = await db.integrationSyncRecord.findMany({ where: { syncJobId: summary.jobId } });
    expect(ledger).toHaveLength(12);
    expect(ledger.every((r) => r.outcome === "applied")).toBe(true);
    const audit = await db.auditEvent.findMany({ where: { entityType: "IntegrationSyncJob", entityId: summary.jobId } });
    expect(audit.map((a) => a.action)).toContain("sync.succeeded");
    const chain = await verifyAuditChain(db, orgId);
    expect(chain.ok).toBe(true);
  });

  it("LTC sync applies residents, delivers the shift summary to needs-review, and creates the carried-over task", async () => {
    const conn = await makeConnection(mgcrSystemId, ltcId, "MGCR happy");
    const summary = await runSync(db, adminCtx, conn.id, "full");
    expect(summary.status).toBe("succeeded");
    expect(summary.processed).toBe(6);
    const residents = await db.ltcResidentReference.findMany({ where: { organizationId: orgId, externalId: { startsWith: "MG-R-" } } });
    expect(residents).toHaveLength(4);
    expect(residents.find((r) => r.externalId === "MG-R-301")?.displayName).toBe("Harold Bennett");
    expect(residents.find((r) => r.externalId === "MG-R-301")?.roomLabel).toBe("Room 214");
    const shiftDoc = await db.document.findFirst({ where: { organizationId: orgId, externalId: "MG-S-20261207" }, include: { aiJobs: true } });
    expect(shiftDoc).not.toBeNull();
    expect(shiftDoc!.aiJobs.some((j) => j.status === "needs-review")).toBe(true);
    const carried = await db.task.findFirst({ where: { organizationId: orgId, externalId: "MG-T-401" } });
    expect(carried).not.toBeNull();
    expect(carried!.module).toBe("ltc");
  });
});

describe("duplicate detection (D1/D2)", () => {
  it("D1: the same full sync twice reports all duplicates and creates nothing new", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV D1");
    const first = await runSync(db, adminCtx, conn.id, "full");
    // The happy-path test already synced these records in this org,
    // so on this fresh connection they land as updates in place —
    // either way, all 12 are recorded, none as duplicates.
    expect(first.applied + first.updated).toBe(12);
    expect(first.duplicates).toBe(0);
    const patientsBefore = await db.clinicPatientReference.count({ where: { organizationId: orgId, externalId: { startsWith: "NV-P-" } } });
    const docsBefore = await db.document.count({ where: { organizationId: orgId, source: "integration" } });
    const second = await runSync(db, adminCtx, conn.id, "full");
    expect(second.status).toBe("succeeded");
    expect(second.duplicates).toBe(12);
    expect(second.applied).toBe(0);
    expect(second.updated).toBe(0);
    expect(await db.clinicPatientReference.count({ where: { organizationId: orgId, externalId: { startsWith: "NV-P-" } } })).toBe(patientsBefore);
    expect(await db.document.count({ where: { organizationId: orgId, source: "integration" } })).toBe(docsBefore);
    const ledger = await db.integrationSyncRecord.findMany({ where: { syncJobId: second.jobId } });
    expect(ledger.every((r) => r.outcome === "duplicate")).toBe(true);
  });

  it("D2: a changed payload updates the row in place and refreshes provenance", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV D2");
    await runSync(db, adminCtx, conn.id, "full");
    bumpRecordVersion("NV-P-101", { ageYears: 79 });
    const second = await runSync(db, adminCtx, conn.id, "incremental");
    expect(second.updated).toBe(1);
    expect(second.duplicates).toBe(11);
    const rows = await db.clinicPatientReference.findMany({ where: { organizationId: orgId, externalId: "NV-P-101" } });
    expect(rows).toHaveLength(1);
    expect(rows[0].ageYears).toBe(79);
    expect((rows[0].provenance as { syncJobId: string }).syncJobId).toBe(second.jobId);
  });
});

describe("forced failure + retry (F1/F2/F3)", () => {
  it("F1: an armed timeout fails the job, flips the connection to error, notifies pointer-only, and shows an inbox sync item", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV F1");
    await armSyncFailure(db, adminCtx, conn.id, "timeout");
    const summary = await runSync(db, adminCtx, conn.id, "full");
    expect(summary.status).toBe("failed");
    expect(summary.processed).toBe(0);
    expect(summary.errorSummary).toContain("did not answer in 10 seconds");
    // A failed job writes no ledger rows at all.
    expect(await db.integrationSyncRecord.count({ where: { syncJobId: summary.jobId } })).toBe(0);
    const after = await db.integrationConnection.findUnique({ where: { id: conn.id } });
    expect(after?.status).toBe("error");
    const job = await db.integrationSyncJob.findUnique({ where: { id: summary.jobId } });
    expect(job?.errorSummary).toContain("no records were changed");
    const audit = await db.auditEvent.findMany({ where: { entityType: "IntegrationSyncJob", entityId: summary.jobId } });
    expect(audit.map((a) => a.action)).toContain("sync.failed");
    const notes = await db.notification.findMany({ where: { organizationId: orgId, userId: managerId, targetEntityId: summary.jobId } });
    expect(notes).toHaveLength(1);
    expect(notes[0].text).not.toContain("Margaret");
    expect(notes[0].text).toBe("A sync needs attention. Open Integrations to see it.");
    const items = await getInboxItems(db, managerCtx, { kind: "sync" });
    expect(items.some((i) => i.sourceId === summary.jobId)).toBe(true);
    expect(items.find((i) => i.sourceId === summary.jobId)?.status).toBe("Needs action");
  });

  it("F2: retry creates a new job with retriedFrom, succeeds, reconnects, and resolves the inbox item", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV F2");
    await armSyncFailure(db, adminCtx, conn.id, "timeout");
    const failed = await runSync(db, adminCtx, conn.id, "full");
    expect(failed.status).toBe("failed");
    const retried = await retrySyncJob(db, adminCtx, failed.jobId);
    expect(retried.status).toBe("succeeded");
    expect(retried.applied + retried.updated).toBe(12);
    const job = await db.integrationSyncJob.findUnique({ where: { id: retried.jobId } });
    expect((job?.provenance as { retriedFrom?: string }).retriedFrom).toBe(failed.jobId);
    const audit = await db.auditEvent.findMany({ where: { entityType: "IntegrationSyncJob", entityId: retried.jobId } });
    expect(audit.map((a) => a.action)).toContain("sync.retried");
    expect(audit.map((a) => a.action)).toContain("sync.succeeded");
    const after = await db.integrationConnection.findUnique({ where: { id: conn.id } });
    expect(after?.status).toBe("connected");
    const items = await getInboxItems(db, managerCtx, { kind: "sync" });
    expect(items.some((i) => i.sourceId === failed.jobId)).toBe(false);
    // A retry of a succeeded job is refused.
    await expect(retrySyncJob(db, adminCtx, retried.jobId)).rejects.toThrow("Only a failed or partial sync can be retried.");
  });

  it("F3: malformed payload is partial — good records applied, bad record failed, retry applies only the failed record", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV F3");
    await armSyncFailure(db, adminCtx, conn.id, "malformed-payload");
    const first = await runSync(db, adminCtx, conn.id, "full");
    expect(first.status).toBe("partial");
    expect(first.failed).toBe(1);
    expect(first.applied + first.updated).toBe(11);
    const ledger = await db.integrationSyncRecord.findMany({ where: { syncJobId: first.jobId } });
    const bad = ledger.find((r) => r.externalId === "NV-P-106")!;
    expect(bad.outcome).toBe("failed");
    expect(bad.errorDetail).toContain("not in the expected format");
    // No patient row from THIS job's malformed record.
    const malformedRows = await db.clinicPatientReference.findMany({ where: { organizationId: orgId, externalId: "NV-P-106" } });
    expect(malformedRows.filter((r) => (r.provenance as { syncJobId?: string }).syncJobId === first.jobId)).toHaveLength(0);
    const retried = await retrySyncJob(db, adminCtx, first.jobId);
    expect(retried.status).toBe("succeeded");
    expect(retried.applied + retried.updated).toBe(1);
    expect(retried.duplicates).toBe(11);
    const afterRows = await db.clinicPatientReference.findMany({ where: { organizationId: orgId, externalId: "NV-P-106" } });
    expect(afterRows.filter((r) => (r.provenance as { syncJobId?: string }).syncJobId === retried.jobId)).toHaveLength(1);
  });

  it("a server-error failure changes nothing and the connection stays in error until a successful retry", async () => {
    const conn = await makeConnection(mgcrSystemId, ltcId, "MGCR 500");
    await armSyncFailure(db, adminCtx, conn.id, "server-error");
    const failed = await runSync(db, adminCtx, conn.id, "full");
    expect(failed.status).toBe("failed");
    expect(failed.errorSummary).toContain("500");
    expect((await db.integrationConnection.findUnique({ where: { id: conn.id } }))?.status).toBe("error");
    const retried = await retrySyncJob(db, managerCtx, failed.jobId);
    expect(retried.status).toBe("succeeded");
  });
});

describe("connector status + test connection", () => {
  it("lists status, last sync and the outcome line; test sets lastTestedAt and audits", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV status");
    await runSync(db, adminCtx, conn.id, "full");
    const rows = await listConnections(db, adminCtx, {});
    const row = rows.find((r) => r.id === conn.id)!;
    expect(row.status).toBe("connected");
    expect(row.lastSyncAt).not.toBeNull();
    expect(row.lastOutcome).toBe("12 applied · 0 duplicates · 0 failed");
    const tested = await testConnection(db, adminCtx, conn.id);
    expect(tested.ok).toBe(true);
    const after = await db.integrationConnection.findUnique({ where: { id: conn.id } });
    expect(after?.lastTestedAt).not.toBeNull();
    const audit = await db.auditEvent.findMany({ where: { entityType: "IntegrationConnection", entityId: conn.id, action: "sync.test" } });
    expect(audit.length).toBeGreaterThanOrEqual(1);
  });

  it("test fails plainly while a failure is armed, and the arming survives the test", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV armed test");
    await armSyncFailure(db, adminCtx, conn.id, "timeout");
    const tested = await testConnection(db, adminCtx, conn.id);
    expect(tested.ok).toBe(false);
    const after = await db.integrationConnection.findUnique({ where: { id: conn.id } });
    expect(after?.lastTestedAt).not.toBeNull();
    // The arming is for the next SYNC, not the test — it is still armed.
    const summary = await runSync(db, adminCtx, conn.id, "full");
    expect(summary.status).toBe("failed");
  });

  it("a disabled connection cannot sync; only an Org Admin can enable or disable it", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV disabled");
    await setConnectionEnabled(db, adminCtx, conn.id, false);
    await expect(runSync(db, adminCtx, conn.id, "full")).rejects.toThrow("disabled");
    await expect(setConnectionEnabled(db, managerCtx, conn.id, true)).rejects.toThrow(PermissionDeniedError);
    await setConnectionEnabled(db, adminCtx, conn.id, true);
    const summary = await runSync(db, adminCtx, conn.id, "full");
    expect(summary.status).toBe("succeeded");
  });

  it("job detail lists every record with its outcome and the retry chain", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV detail");
    await armSyncFailure(db, adminCtx, conn.id, "timeout");
    const failed = await runSync(db, adminCtx, conn.id, "full");
    const retried = await retrySyncJob(db, adminCtx, failed.jobId);
    const detail = await getSyncJobDetail(db, adminCtx, retried.jobId);
    expect(detail.records).toHaveLength(12);
    expect(detail.retriedFrom).toBe(failed.jobId);
    const failedDetail = await getSyncJobDetail(db, adminCtx, failed.jobId);
    expect(failedDetail.retriedBy?.id).toBe(retried.jobId);
    expect(failedDetail.retriedBy?.status).toBe("succeeded");
    const connDetail = await getConnectionDetail(db, adminCtx, conn.id);
    expect(connDetail.jobs).toHaveLength(2);
    expect(connDetail.canManage).toBe(true);
  });
});

describe("authorized outbound", () => {
  async function makeAppt(): Promise<string> {
    const referral = await db.clinicReferral.findFirst({ where: { organizationId: orgId, referenceNo: "REF-1042" } });
    const appt = await db.clinicAppointmentReference.create({
      data: { organizationId: orgId, referralId: referral!.id, specialistName: "Dr. R. Patel — Cardiology", scheduledAt: new Date("2026-12-16T10:30:00-05:00"), location: "Riverside Clinic — Cardiology", status: "booked", createdById: adminCtx.user.id },
    });
    return appt.id;
  }

  async function makeHandover(signed: boolean): Promise<string> {
    // (organizationId, facilityId, shiftDate, outgoingShift) is
    // unique — the unsigned and signed handovers need different dates.
    const day = signed ? "2026-12-06" : "2026-12-05";
    return (
      await db.ltcShiftHandover.create({
        data: {
          organizationId: orgId,
          facilityId: ltcId,
          shiftDate: new Date(`${day}T00:00:00.000Z`),
          outgoingShift: "day",
          incomingShift: "night",
          boundaryAt: new Date(`${day}T19:00:00-05:00`),
          status: signed ? "signed" : "draft",
          outgoingSignedById: signed ? adminCtx.user.id : null,
          outgoingSignedAt: signed ? new Date(`${day}T18:45:00-05:00`) : null,
          incomingSignedById: signed ? adminCtx.user.id : null,
          incomingSignedAt: signed ? new Date(`${day}T19:00:00-05:00`) : null,
        },
      })
    ).id;
  }

  it("appointment confirmation: draft → approve → sent → acknowledged with the full audit chain", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV outbound");
    const apptId = await makeAppt();
    const { id } = await requestOutboundUpdate(db, managerCtx, { connectionId: conn.id, kind: "appointment-confirmation", targetType: "appointment-reference", targetId: apptId });
    const pending = await db.integrationOutboundUpdate.findUnique({ where: { id } });
    expect(pending?.status).toBe("pending-approval");
    expect(JSON.stringify(pending?.payloadSummary)).not.toContain("Margaret");
    const result = await approveOutboundUpdate(db, managerCtx, id);
    expect(result.status).toBe("acknowledged");
    expect(result.ackId).toMatch(/^SIM-ACK-/);
    const done = await db.integrationOutboundUpdate.findUnique({ where: { id } });
    expect(done?.simulatorAckId).toBe(result.ackId);
    expect(done?.approvedById).toBe(managerCtx.user.id);
    const audit = await db.auditEvent.findMany({ where: { entityType: "IntegrationOutboundUpdate", entityId: id }, orderBy: { createdAt: "asc" } });
    expect(audit.map((a) => a.action)).toEqual([
      "sync.outbound-requested",
      "sync.outbound-approved",
      "sync.outbound-sent",
      "sync.outbound-acknowledged",
    ]);
    const sent = audit.find((a) => a.action === "sync.outbound-sent")!;
    expect(JSON.stringify(sent.after)).not.toContain("Margaret");
  });

  it("an unsigned handover can never be sent; a signed one can", async () => {
    const conn = await makeConnection(mgcrSystemId, ltcId, "MGCR outbound");
    const unsigned = await makeHandover(false);
    await expect(
      requestOutboundUpdate(db, managerCtx, { connectionId: conn.id, kind: "handover-summary", targetType: "handover", targetId: unsigned }),
    ).rejects.toThrow("Only a signed handover can be sent");
    const signed = await makeHandover(true);
    const { id } = await requestOutboundUpdate(db, managerCtx, { connectionId: conn.id, kind: "handover-summary", targetType: "handover", targetId: signed });
    const result = await approveOutboundUpdate(db, adminCtx, id);
    expect(result.status).toBe("acknowledged");
  });

  it("a rejected update stays visible with its reason and is never sent; a Clinician cannot approve", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV reject");
    const apptId = await makeAppt();
    const { id } = await requestOutboundUpdate(db, managerCtx, { connectionId: conn.id, kind: "appointment-confirmation", targetType: "appointment-reference", targetId: apptId });
    await expect(rejectOutboundUpdate(db, managerCtx, id, "")).rejects.toThrow("Give a reason");
    await expect(approveOutboundUpdate(db, clinicianCtx, id)).rejects.toThrow(PermissionDeniedError);
    await rejectOutboundUpdate(db, managerCtx, id, "Wrong appointment — the patient asked to move it.");
    const row = await db.integrationOutboundUpdate.findUnique({ where: { id } });
    expect(row?.status).toBe("rejected");
    expect(row?.rejectionReason).toBe("Wrong appointment — the patient asked to move it.");
    await expect(approveOutboundUpdate(db, managerCtx, id)).rejects.toThrow("only a pending update can be approved");
  });

  it("drafting the same pending update twice does not queue it twice", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV dedup");
    const apptId = await makeAppt();
    const first = await requestOutboundUpdate(db, managerCtx, { connectionId: conn.id, kind: "appointment-confirmation", targetType: "appointment-reference", targetId: apptId });
    const second = await requestOutboundUpdate(db, managerCtx, { connectionId: conn.id, kind: "appointment-confirmation", targetType: "appointment-reference", targetId: apptId });
    expect(second.id).toBe(first.id);
  });
});

describe("permissions + scoping", () => {
  it("Facility Manager can run a sync and retry at their facility; Clinician cannot run one", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV FM");
    const summary = await runSync(db, managerCtx, conn.id, "full");
    expect(summary.status).toBe("succeeded");
    const clinicianConn = await makeConnection(nvSystemId, clinicId, "NV clinician");
    await expect(runSync(db, clinicianCtx, clinicianConn.id, "full")).rejects.toThrow(PermissionDeniedError);
    await expect(armSyncFailure(db, clinicianCtx, clinicianConn.id, "timeout")).rejects.toThrow(PermissionDeniedError);
  });

  it("an LTC-only user sees only Maple Grove connectors — never a Riverside one", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV hidden");
    await runSync(db, adminCtx, conn.id, "full");
    const visible = await listConnections(db, ltcOnlyCtx, {});
    expect(visible.length).toBeGreaterThanOrEqual(1);
    expect(visible.every((c) => c.facilityId === ltcId)).toBe(true);
    expect(visible.some((c) => c.id === conn.id)).toBe(false);
    const failedJobs = await listFailedSyncJobs(db, ltcOnlyCtx);
    expect(failedJobs.every((j) => j.job.connectionId !== conn.id)).toBe(true);
    await expect(getConnectionDetail(db, ltcOnlyCtx, conn.id)).rejects.toThrow(TenantAccessError);
    expect(await listConnections(db, noRoleCtx, {})).toHaveLength(0);
  });

  it("cross-tenant access is refused", async () => {
    const otherOrg = await makeOrg(db);
    const otherUser = await makeUser(db, otherOrg.id, { name: "Other Admin", role: "Organization Admin" });
    const otherCtx = ctxFor(otherUser, ["Organization Admin"]);
    const conn = await makeConnection(nvSystemId, clinicId, "NV x-tenant");
    await expect(runSync(db, otherCtx, conn.id, "full")).rejects.toThrow(TenantAccessError);
  });

  it("Auditor reads but cannot run a sync", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV auditor");
    await runSync(db, adminCtx, conn.id, "full");
    expect((await listConnections(db, auditorCtx, {})).length).toBeGreaterThanOrEqual(1);
    await expect(runSync(db, auditorCtx, conn.id, "full")).rejects.toThrow(PermissionDeniedError);
  });
});

describe("reporting figures", () => {
  it("sync succeeded / failed-now / duplicates / outbound acknowledged reconcile with their lists", async () => {
    const conn = await makeConnection(nvSystemId, clinicId, "NV reports");
    await runSync(db, adminCtx, conn.id, "full");
    await armSyncFailure(db, adminCtx, conn.id, "timeout");
    const failed = await runSync(db, adminCtx, conn.id, "full");
    const figures = await integrationReportFigures(db, adminCtx, "all");
    expect(figures.succeeded).toBeGreaterThanOrEqual(1);
    expect(figures.failedNow).toBeGreaterThanOrEqual(1);
    expect(figures.duplicates).toBeGreaterThanOrEqual(0);
    // Retry the failed job to success — failed-now drops by one.
    await retrySyncJob(db, adminCtx, failed.jobId);
    const after = await integrationReportFigures(db, adminCtx, "all");
    expect(after.failedNow).toBe(figures.failedNow - 1);
    expect(after.succeeded).toBe(figures.succeeded + 1);
    const failedJobs = await listFailedSyncJobs(db, adminCtx);
    expect(after.failedNow).toBe(failedJobs.length);
  });
});
