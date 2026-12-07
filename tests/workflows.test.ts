// Workflow engine tests — manual advance, invalid transitions,
// auto-advance from documents and tasks, cancel with reason, and
// template creation permissions.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import {
  startWorkflow,
  advanceWorkflow,
  completeWorkflow,
  cancelWorkflow,
  createTemplate,
  templateSteps,
} from "../src/lib/services/workflows";
import { createDocumentRecord, processDocument, sha256Hex } from "../src/lib/services/documents";
import { createTask } from "../src/lib/services/tasks";
import { PermissionDeniedError } from "../src/lib/permissions";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let clinicId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let managerCtx: ReturnType<typeof ctxFor>;
let templateId: string;

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const clinic = await db.facility.create({ data: { organizationId: orgId, name: "WF Clinic", kind: "clinic" } });
  clinicId = clinic.id;
  const admin = await makeUser(db, orgId, { email: `${uniq("wadmin")}@test.demo`, name: "WF Admin" });
  const manager = await makeUser(db, orgId, { email: `${uniq("wmgr")}@test.demo`, name: "WF Manager" });
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: manager.id, facilityId: clinic.id } });
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  managerCtx = ctxFor(manager, ["Facility Manager"]);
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
  await db.$disconnect();
});

describe("workflow engine", () => {
  it("parses string steps and labels them", () => {
    expect(templateSteps({ steps: ["received", "task-assigned"] })).toEqual([
      { id: "received", label: "Received" },
      { id: "task-assigned", label: "Task Assigned" },
    ]);
  });

  it("manual advance moves one step, complete only from the last step", async () => {
    const { id } = await startWorkflow(db, adminCtx, { templateId, facilityId: clinicId });
    const inst = await db.workflowInstance.findUnique({ where: { id } });
    expect(inst?.currentStep).toBe("received");
    // Completing early is refused.
    await expect(completeWorkflow(db, adminCtx, id)).rejects.toThrow(/last step/i);
    await advanceWorkflow(db, adminCtx, id);
    await advanceWorkflow(db, adminCtx, id);
    await advanceWorkflow(db, adminCtx, id);
    const mid = await db.workflowInstance.findUnique({ where: { id } });
    expect(mid?.currentStep).toBe("task-assigned");
    // Advancing past the last step is refused.
    await advanceWorkflow(db, adminCtx, id);
    const last = await db.workflowInstance.findUnique({ where: { id } });
    expect(last?.currentStep).toBe("follow-up-done");
    await expect(advanceWorkflow(db, adminCtx, id)).rejects.toThrow(/last step/i);
    await completeWorkflow(db, adminCtx, id);
    const done = await db.workflowInstance.findUnique({ where: { id } });
    expect(done?.status).toBe("completed");
    expect(done?.finishedAt).not.toBeNull();
    // No further transitions on a completed instance.
    await expect(advanceWorkflow(db, adminCtx, id)).rejects.toThrow(/not running/i);
    const audit = await db.auditEvent.findMany({ where: { organizationId: orgId, entityType: "WorkflowInstance", entityId: id } });
    expect(audit.map((a) => a.action)).toContain("workflow.start");
    expect(audit.map((a) => a.action)).toContain("workflow.complete");
  });

  it("cancel needs a reason and ends the instance", async () => {
    const { id } = await startWorkflow(db, adminCtx, { templateId, facilityId: clinicId });
    await expect(cancelWorkflow(db, adminCtx, id, "  ")).rejects.toThrow(/why/i);
    await cancelWorkflow(db, adminCtx, id, "Referral withdrawn by the sender.");
    const inst = await db.workflowInstance.findUnique({ where: { id } });
    expect(inst?.status).toBe("cancelled");
    expect((inst?.context as { cancelReason?: string }).cancelReason).toBe("Referral withdrawn by the sender.");
  });

  it("a classified referral document auto-starts and auto-advances to 'classified'", async () => {
    const bytes = Buffer.from("x", "utf8");
    const { id: docId } = await createDocumentRecord(db, adminCtx, {
      title: "Auto referral",
      facilityId: clinicId,
      fileName: "r.txt",
      mimeType: "text/plain",
      byteSize: bytes.length,
      sha256: sha256Hex(bytes),
      storagePath: null,
    });
    const outcome = await db.$transaction((tx) =>
      processDocument(
        tx,
        adminCtx,
        docId,
        "Referral letter. Patient: Margaret Ellis. Referred to Dr. R. Patel — Cardiology. Date: Dec 5, 2026. Reference: REF-2001.",
        null,
      ),
    );
    expect(outcome.workflowInstanceId).not.toBeNull();
    const inst = await db.workflowInstance.findUnique({ where: { id: outcome.workflowInstanceId! } });
    expect(inst?.currentStep).toBe("classified");
  });

  it("creating a task linked to the instance auto-advances 'task-assigned'", async () => {
    const bytes = Buffer.from("x", "utf8");
    const { id: docId } = await createDocumentRecord(db, adminCtx, {
      title: "Auto referral 2",
      facilityId: clinicId,
      fileName: "r2.txt",
      mimeType: "text/plain",
      byteSize: bytes.length,
      sha256: sha256Hex(bytes),
      storagePath: null,
    });
    const outcome = await db.$transaction((tx) =>
      processDocument(
        tx,
        adminCtx,
        docId,
        "Referral letter. Patient: Margaret Ellis. Referred to Dr. R. Patel — Cardiology. Date: Dec 5, 2026. Reference: REF-2002.",
        null,
      ),
    );
    const instId = outcome.workflowInstanceId!;
    // Move to 'reviewed' manually, then create the follow-up task.
    await advanceWorkflow(db, adminCtx, instId);
    const before = await db.workflowInstance.findUnique({ where: { id: instId } });
    expect(before?.currentStep).toBe("reviewed");
    await createTask(db, adminCtx, {
      title: "Follow up on referral",
      facilityId: clinicId,
      relatedEntityType: "document",
      relatedEntityId: docId,
    });
    const after = await db.workflowInstance.findUnique({ where: { id: instId } });
    expect(after?.currentStep).toBe("task-assigned");
  });

  it("a clinician cannot create a template or start a workflow", async () => {
    const clinician = await makeUser(db, orgId, { email: `${uniq("wclin")}@test.demo` });
    const clinCtx = ctxFor(clinician, ["Clinician"]);
    await expect(
      createTemplate(db, clinCtx, { name: "Nope", module: "clinic", steps: ["a", "b"] }),
    ).rejects.toThrow(PermissionDeniedError);
    await expect(startWorkflow(db, clinCtx, { templateId, facilityId: clinicId })).rejects.toThrow(PermissionDeniedError);
  });

  it("a template needs at least two steps", async () => {
    await expect(createTemplate(db, adminCtx, { name: "Too short", module: "clinic", steps: ["only"] })).rejects.toThrow(
      /at least two steps/i,
    );
  });
});
