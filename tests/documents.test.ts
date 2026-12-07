// Documents service tests — upload → process → review → file, plus
// the low-confidence path that must block filing until a human
// confirms it, and cross-tenant isolation.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import {
  createDocumentRecord,
  processDocument,
  reviewAiResult,
  confirmDocument,
  fileDocument,
  extractTextFromUpload,
  sha256Hex,
} from "../src/lib/services/documents";
import { PermissionDeniedError } from "../src/lib/permissions";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let clinicId: string;
let ltcId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let managerCtx: ReturnType<typeof ctxFor>;

const REFERRAL_TEXT =
  "Referral letter — Cardiology\nPatient: Margaret Ellis\nReferred to: Dr. R. Patel — Cardiology\nReason: chest pain on exertion, please see within 2 weeks.\nReferring physician: Dr. A. Chen\nDate: Dec 5, 2026\nReference: REF-1042";
const VAGUE_TEXT = "Note — someone called about a resident. Follow up sometime. No details were written down.";

async function makeDoc(facilityId: string, title = "Test document") {
  const bytes = Buffer.from("x", "utf8");
  return createDocumentRecord(db, adminCtx, {
    title,
    facilityId,
    fileName: "test.txt",
    mimeType: "text/plain",
    byteSize: bytes.length,
    sha256: sha256Hex(bytes),
    storagePath: null,
  });
}

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const clinic = await db.facility.create({ data: { organizationId: orgId, name: "Test Clinic", kind: "clinic" } });
  const ltc = await db.facility.create({ data: { organizationId: orgId, name: "Test LTC", kind: "ltc" } });
  clinicId = clinic.id;
  ltcId = ltc.id;
  const admin = await makeUser(db, orgId, { email: `${uniq("dadmin")}@test.demo`, name: "Doc Admin" });
  const manager = await makeUser(db, orgId, { email: `${uniq("dmgr")}@test.demo`, name: "Doc Manager", role: "Facility Manager" });
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: manager.id, facilityId: ltc.id } });
  // Referral-intake template, so auto-start has somewhere to go.
  await db.workflowTemplate.create({
    data: {
      organizationId: orgId,
      module: "clinic",
      name: "Referral intake",
      description: "seeded for tests",
      definition: { steps: ["received", "classified", "reviewed", "task-assigned", "follow-up-done"] },
    },
  });
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  managerCtx = ctxFor(manager, ["Facility Manager"]);
});

afterAll(async () => {
  await db.$disconnect();
});

describe("documents: upload → process → review → file", () => {
  it("sets retention from the org default and stores version metadata", async () => {
    const { id } = await makeDoc(clinicId, "Retention doc");
    const doc = await db.document.findUnique({ where: { id }, include: { versions: true } });
    expect(doc?.status).toBe("received");
    expect(doc?.retentionUntil).not.toBeNull();
    const days = Math.round(((doc!.retentionUntil!.getTime() - doc!.createdAt.getTime()) / 86400000));
    expect(days).toBe(2555);
    expect(doc?.versions).toHaveLength(1);
    expect(doc?.versions[0].sha256).toHaveLength(64);
  });

  it("processes a referral: classified, extracted, workflow auto-started at 'classified'", async () => {
    const { id } = await makeDoc(clinicId, "Referral doc");
    const outcome = await db.$transaction((tx) => processDocument(tx, adminCtx, id, REFERRAL_TEXT, null));
    expect(outcome.classification).toBe("referral");
    expect(outcome.needsReview).toBe(false);
    expect(outcome.workflowInstanceId).not.toBeNull();
    const doc = await db.document.findUnique({ where: { id } });
    expect(doc?.status).toBe("extracted");
    expect(doc?.classification).toBe("referral");
    const inst = await db.workflowInstance.findUnique({ where: { id: outcome.workflowInstanceId! }, include: { template: true } });
    expect(inst?.template.name).toBe("Referral intake");
    expect(inst?.status).toBe("running");
    expect(inst?.currentStep).toBe("classified");
    const jobs = await db.aiProcessingJob.findMany({ where: { documentId: id } });
    expect(jobs).toHaveLength(2);
    expect(jobs.every((j) => j.status === "succeeded")).toBe(true);
    expect(jobs.every((j) => j.provider === "local")).toBe(true);
  });

  it("a vague note goes to needs-review and cannot be filed until confirmed", async () => {
    const { id } = await makeDoc(ltcId, "Vague note doc");
    const outcome = await db.$transaction((tx) => processDocument(tx, adminCtx, id, VAGUE_TEXT, null));
    expect(outcome.needsReview).toBe(true);
    expect(outcome.workflowInstanceId).toBeNull();
    const doc = await db.document.findUnique({ where: { id } });
    expect(doc?.status).toBe("received");
    const jobs = await db.aiProcessingJob.findMany({ where: { documentId: id } });
    expect(jobs.every((j) => j.status === "needs-review")).toBe(true);
    // Filing is refused while review is outstanding.
    await expect(fileDocument(db, adminCtx, id)).rejects.toThrow(/verified/);
    // The LTC facility manager was notified (pointer only).
    const mgr = await db.user.findFirst({ where: { organizationId: orgId, email: { contains: "dmgr" } } });
    const note = await db.notification.findFirst({
      where: { organizationId: orgId, userId: mgr!.id, targetEntityId: id },
    });
    expect(note).not.toBeNull();
    expect(note!.text).not.toMatch(/Margaret|resident|chest/i);
    // Human confirmation resolves the field-less review, then filing works.
    await confirmDocument(db, adminCtx, id);
    const confirmed = await db.document.findUnique({ where: { id } });
    expect(confirmed?.status).toBe("verified");
    await fileDocument(db, adminCtx, id);
    const filed = await db.document.findUnique({ where: { id } });
    expect(filed?.status).toBe("filed");
  });

  it("field-by-field review: verify each field, then confirm, then file", async () => {
    const { id } = await makeDoc(clinicId, "Review doc");
    // Force a needs-review extraction by processing a thin text, then
    // verify via the review path on a richer one.
    await db.$transaction((tx) => processDocument(tx, adminCtx, id, REFERRAL_TEXT, null));
    const job = await db.aiProcessingJob.findFirst({ where: { documentId: id, kind: "extraction" }, include: { results: true } });
    const result = job!.results[0];
    const fields = (result.output as { fields: { key: string; value: string }[] }).fields;
    expect(fields.length).toBeGreaterThan(0);
    for (const f of fields) {
      await reviewAiResult(db, adminCtx, result.id, { fieldKey: f.key, value: f.value });
    }
    const after = await db.aiProcessingResult.findUnique({ where: { id: result.id } });
    expect(after?.status).toBe("verified");
    const audit = await db.auditEvent.findFirst({ where: { organizationId: orgId, action: "ai.review", entityId: result.id } });
    expect(audit).not.toBeNull();
    await confirmDocument(db, adminCtx, id);
    await fileDocument(db, adminCtx, id);
    const filed = await db.document.findUnique({ where: { id } });
    expect(filed?.status).toBe("filed");
  });

  it("confirm is refused while an extracted field is still unverified", async () => {
    const { id } = await makeDoc(clinicId, "Half-reviewed doc");
    // One extractable field only: extraction confidence 0.65, below the
    // 0.70 threshold, with that field still unverified.
    const thin = "Date: Dec 5, 2026.";
    const outcome = await db.$transaction((tx) => processDocument(tx, adminCtx, id, thin, null));
    expect(outcome.needsReview).toBe(true);
    await expect(confirmDocument(db, adminCtx, id)).rejects.toThrow(/verify every extracted field/i);
  });

  it("a user without documents.create cannot create a document", async () => {
    const auditor = await makeUser(db, orgId, { email: `${uniq("daud")}@test.demo` });
    const auditorCtx = ctxFor(auditor, ["Auditor"]);
    await expect(
      createDocumentRecord(db, auditorCtx, {
        title: "Nope",
        facilityId: clinicId,
        fileName: "x.txt",
        mimeType: "text/plain",
        byteSize: 1,
        sha256: "a".repeat(64),
        storagePath: null,
      }),
    ).rejects.toThrow(PermissionDeniedError);
  });

  it("a manager cannot process a document in another facility", async () => {
    const { id } = await makeDoc(clinicId, "Cross-facility doc");
    await expect(db.$transaction((tx) => processDocument(tx, managerCtx, id, REFERRAL_TEXT, null))).rejects.toThrow();
  });

  it("text extraction reads .txt fully and labels an unreadable PDF honestly", async () => {
    const txt = await extractTextFromUpload(Buffer.from("hello world", "utf8"), "text/plain", "a.txt");
    expect(txt.text).toBe("hello world");
    const pdf = await extractTextFromUpload(Buffer.from("%PDF- garbage", "utf8"), "application/pdf", "a.pdf");
    expect(pdf.text).toBeNull();
    expect(pdf.note).toMatch(/extraction unavailable/i);
  });
});
