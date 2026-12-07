// Phase 2 fix-round tests (Dec 7, 2026):
// 1. follow-up links — inbox mapping + task link storage;
// 2. workflow start/advance by a manager, refused for Reception;
// 3. Toronto-time rendering of a known instant (the UAT case).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import { formatCalendarDate, formatDate, formatDateTime } from "../src/lib/dates";
import { getInboxItems, relatedLinkForInboxItem } from "../src/lib/services/inbox";
import { createTask } from "../src/lib/services/tasks";
import { advanceWorkflow, startWorkflow } from "../src/lib/services/workflows";
import { PermissionDeniedError } from "../src/lib/permissions";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let clinicId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let managerCtx: ReturnType<typeof ctxFor>;
let receptionCtx: ReturnType<typeof ctxFor>;
let templateId: string;
let docId: string;

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const clinic = await db.facility.create({ data: { organizationId: orgId, name: "Fix Clinic", kind: "clinic" } });
  clinicId = clinic.id;
  const admin = await makeUser(db, orgId, { email: `${uniq("fadmin")}@test.demo`, name: "Fix Admin" });
  const manager = await makeUser(db, orgId, { email: `${uniq("fmgr")}@test.demo`, name: "Fix Manager" });
  const reception = await makeUser(db, orgId, { email: `${uniq("frec")}@test.demo`, name: "Fix Reception" });
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: manager.id, facilityId: clinic.id } });
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: reception.id, facilityId: clinic.id } });
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  managerCtx = ctxFor(manager, ["Facility Manager"]);
  receptionCtx = ctxFor(reception, ["Reception"]);
  const t = await db.workflowTemplate.create({
    data: {
      organizationId: orgId,
      module: "clinic",
      name: "Fix intake",
      definition: { steps: ["received", "classified", "reviewed"] },
    },
  });
  templateId = t.id;
  const doc = await db.document.create({
    data: { organizationId: orgId, facilityId: clinic.id, title: "Fix doc waiting", status: "received", createdById: admin.id },
  });
  docId = doc.id;
  await db.aiProcessingJob.create({
    data: { organizationId: orgId, facilityId: clinic.id, documentId: doc.id, kind: "classification", status: "needs-review", modelId: "healthos-local-doc-1", provider: "local" },
  });
});

afterAll(async () => {
  await db.$disconnect();
});

describe("Toronto-time rendering (UAT case: 1:25 p.m. EST, not 6:25 p.m. UTC)", () => {
  it("renders a known instant in America/Toronto", () => {
    // The UAT task was created ~1:25 p.m. EST (18:25:47Z) and showed
    // as 6:25:47 p.m. — the UTC rendering this fix replaces.
    expect(formatDateTime("2026-12-07T18:25:47Z")).toBe("2026-12-07, 1:25:47 p.m.");
    expect(formatDateTime(new Date("2026-12-07T18:25:47Z"))).toBe("2026-12-07, 1:25:47 p.m.");
  });

  it("renders the Toronto calendar day for a date-only instant", () => {
    // 04:30Z is still Dec 6 in Toronto.
    expect(formatDate("2026-12-07T04:30:00Z")).toBe("2026-12-06");
    expect(formatDate("2026-12-07T18:25:47Z")).toBe("2026-12-07");
  });

  it("keeps a UTC-midnight due date on the chosen day", () => {
    // Due dates are stored as UTC midnight of the chosen day; Toronto
    // rendering would show the day before.
    expect(formatCalendarDate("2026-12-07")).toBe("2026-12-07");
    expect(formatCalendarDate(new Date("2026-12-07T00:00:00Z"))).toBe("2026-12-07");
  });

  it("renders an em-dash for a missing value", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDate(undefined)).toBe("—");
  });
});

describe("follow-up task links", () => {
  it("maps every inbox kind to its link (or none for a notification)", () => {
    expect(relatedLinkForInboxItem({ sourceType: "document", sourceId: "d1" })).toEqual({ type: "document", id: "d1" });
    expect(relatedLinkForInboxItem({ sourceType: "communication", sourceId: "c1" })).toEqual({ type: "communication", id: "c1" });
    expect(relatedLinkForInboxItem({ sourceType: "task", sourceId: "t1" })).toEqual({ type: "task", id: "t1" });
    expect(relatedLinkForInboxItem({ sourceType: "ai-job", sourceId: "j1", documentId: "d9" })).toEqual({ type: "document", id: "d9" });
    expect(relatedLinkForInboxItem({ sourceType: "ai-job", sourceId: "j1", documentId: null })).toBeNull();
    expect(relatedLinkForInboxItem({ sourceType: "notification", sourceId: "n1" })).toBeNull();
  });

  it("an AI-review inbox item carries its document id", async () => {
    const items = await getInboxItems(db, adminCtx, { module: "all" });
    const ai = items.find((i) => i.kind === "ai-job");
    expect(ai).toBeDefined();
    expect(ai!.documentId).toBe(docId);
    expect(ai!.href).toBe(`/app/documents/${docId}`);
  });

  it("a task created from a document stores the link", async () => {
    const { id } = await createTask(db, adminCtx, {
      title: "Follow up: Fix doc waiting",
      facilityId: clinicId,
      relatedEntityType: "document",
      relatedEntityId: docId,
    });
    const saved = await db.task.findUnique({ where: { id } });
    expect(saved?.relatedEntityType).toBe("document");
    expect(saved?.relatedEntityId).toBe(docId);
  });

  it("a task created from a task stores the link", async () => {
    const source = await createTask(db, adminCtx, { title: "Source task", facilityId: clinicId });
    const { id } = await createTask(db, adminCtx, {
      title: "Follow up: Source task",
      facilityId: clinicId,
      relatedEntityType: "task",
      relatedEntityId: source.id,
    });
    const saved = await db.task.findUnique({ where: { id } });
    expect(saved?.relatedEntityType).toBe("task");
    expect(saved?.relatedEntityId).toBe(source.id);
  });
});

describe("workflow start and advance (manager can, Reception cannot)", () => {
  it("a manager starts an instance from a template and advances a step", async () => {
    const { id } = await startWorkflow(db, managerCtx, { templateId, facilityId: clinicId });
    const started = await db.workflowInstance.findUnique({ where: { id } });
    expect(started?.status).toBe("running");
    expect(started?.currentStep).toBe("received");
    await advanceWorkflow(db, managerCtx, id);
    const advanced = await db.workflowInstance.findUnique({ where: { id } });
    expect(advanced?.currentStep).toBe("classified");
    const history = await db.auditEvent.findMany({
      where: { entityType: "WorkflowInstance", entityId: id },
      select: { action: true },
    });
    expect(history.map((h) => h.action)).toEqual(["workflow.start", "workflow.advance"]);
  });

  it("Reception cannot start an instance or advance one", async () => {
    await expect(startWorkflow(db, receptionCtx, { templateId, facilityId: clinicId })).rejects.toBeInstanceOf(
      PermissionDeniedError,
    );
    const { id } = await startWorkflow(db, managerCtx, { templateId, facilityId: clinicId });
    await expect(advanceWorkflow(db, receptionCtx, id)).rejects.toBeInstanceOf(PermissionDeniedError);
    const untouched = await db.workflowInstance.findUnique({ where: { id } });
    expect(untouched?.currentStep).toBe("received");
  });
});
