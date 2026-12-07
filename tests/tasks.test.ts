import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import { createTask, transitionTask } from "../src/lib/services/tasks";
import { facilityIdsFor, taskScope } from "../src/lib/access";
import { PermissionDeniedError } from "../src/lib/permissions";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let facilityId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let staffCtx: ReturnType<typeof ctxFor>;
let otherCtx: ReturnType<typeof ctxFor>;

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const facility = await db.facility.create({
    data: { organizationId: orgId, name: "Test Facility", kind: "ltc" },
  });
  facilityId = facility.id;
  const admin = await makeUser(db, orgId, { email: `${uniq("tadmin")}@test.demo`, name: "Task Admin" });
  const staff = await makeUser(db, orgId, { email: `${uniq("tstaff")}@test.demo`, name: "Task Staff" });
  const other = await makeUser(db, orgId, { email: `${uniq("tother")}@test.demo`, name: "Task Other" });
  for (const [u, f] of [[admin, facility.id], [staff, facility.id], [other, facility.id]] as const) {
    await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: u.id, facilityId: f } });
  }
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  staffCtx = ctxFor(staff, ["Care Staff"]);
  otherCtx = ctxFor(other, ["Care Staff"]);
});

afterAll(async () => {
  await db.$disconnect();
});

describe("one task model (Care Handover history + HCM shape)", () => {
  it("creates a task with a 'created' history event and an audit event", async () => {
    const { id } = await createTask(db, staffCtx, {
      title: "Test task one",
      facilityId,
      assigneeId: staffCtx.user.id,
      priority: "high",
    });
    const task = await db.task.findUnique({ where: { id }, include: { events: true } });
    expect(task?.status).toBe("open");
    expect(task?.events).toHaveLength(1);
    expect(task?.events[0].type).toBe("created");
    const audit = await db.auditEvent.findFirst({ where: { organizationId: orgId, action: "task.create", entityId: id } });
    expect(audit).not.toBeNull();
  });

  it("start → complete appends history in order and records completion", async () => {
    const { id } = await createTask(db, staffCtx, { title: "Test task two", facilityId, assigneeId: staffCtx.user.id });
    await transitionTask(db, staffCtx, id, "start");
    await transitionTask(db, staffCtx, id, "complete", { note: "All done." });
    const task = await db.task.findUnique({ where: { id }, include: { events: { orderBy: { at: "asc" } } } });
    expect(task?.status).toBe("done");
    expect(task?.completedNote).toBe("All done.");
    expect(task?.completedAt).not.toBeNull();
    expect(task?.events.map((e) => e.type)).toEqual(["created", "start", "complete"]);
  });

  it("completing another worker's task without reassignment is refused", async () => {
    const { id } = await createTask(db, staffCtx, { title: "Test task three", facilityId, assigneeId: staffCtx.user.id });
    await expect(transitionTask(db, otherCtx, id, "complete")).rejects.toThrow(PermissionDeniedError);
    const task = await db.task.findUnique({ where: { id } });
    expect(task?.status).toBe("open");
  });

  it("reassign then complete works for the new assignee", async () => {
    const { id } = await createTask(db, staffCtx, { title: "Test task four", facilityId, assigneeId: staffCtx.user.id });
    await transitionTask(db, adminCtx, id, "reassign", { assigneeId: otherCtx.user.id });
    await transitionTask(db, otherCtx, id, "complete");
    const task = await db.task.findUnique({ where: { id }, include: { events: true } });
    expect(task?.status).toBe("done");
    expect(task?.assigneeId).toBe(otherCtx.user.id);
    expect(task?.events.map((e) => e.type)).toContain("reassigned");
  });

  it("carry-forward keeps the task open with a carried-forward event", async () => {
    const { id } = await createTask(db, staffCtx, { title: "Test task five", facilityId, assigneeId: staffCtx.user.id, originShift: "Day 2026-12-06" });
    await transitionTask(db, staffCtx, id, "carry-forward", { originShift: "Night 2026-12-06" });
    const task = await db.task.findUnique({ where: { id }, include: { events: true } });
    expect(task?.status).toBe("open");
    expect(task?.originShift).toBe("Night 2026-12-06");
    expect(task?.events.map((e) => e.type)).toContain("carried-forward");
  });

  it("escalate flags the task and a manager can complete it", async () => {
    const { id } = await createTask(db, staffCtx, { title: "Test task six", facilityId, assigneeId: staffCtx.user.id });
    await transitionTask(db, staffCtx, id, "escalate", { note: "Needs a manager." });
    const escalated = await db.task.findUnique({ where: { id } });
    expect(escalated?.escalated).toBe(true);
    await transitionTask(db, adminCtx, id, "complete");
    const done = await db.task.findUnique({ where: { id } });
    expect(done?.status).toBe("done");
  });

  it("task_events are append-only: UPDATE/DELETE rejected by the trigger", async () => {
    const { id } = await createTask(db, staffCtx, { title: "Test task seven", facilityId });
    const event = await db.taskEvent.findFirst({ where: { taskId: id } });
    await expect(
      db.$executeRaw`UPDATE task_events SET type = 'tampered' WHERE id = ${event!.id}::uuid`,
    ).rejects.toThrow(/append-only/);
    await expect(
      db.$executeRaw`DELETE FROM task_events WHERE id = ${event!.id}::uuid`,
    ).rejects.toThrow(/append-only/);
  });

  it("a user with no tasks permission cannot create a task", async () => {
    const auditor = await makeUser(db, orgId, { email: `${uniq("taud")}@test.demo` });
    const auditorCtx = ctxFor(auditor, ["Auditor"]);
    await expect(createTask(db, auditorCtx, { title: "Should not exist", facilityId })).rejects.toThrow(
      PermissionDeniedError,
    );
  });

  it("organisation-wide tasks (no facility) appear in the list scope and dashboard counts", async () => {
    // Regression: the list/dashboard scope was `facilityId: { in: allowed }`,
    // which SQL-wise never matches NULL, so an org-wide task created via
    // /app/tasks/new (Facility left at "Organisation-wide") was written
    // but invisible in every list, search and count.
    const orgWide = await createTask(db, staffCtx, {
      title: `Org-wide ${uniq("scope")}`,
      assigneeId: staffCtx.user.id,
    });
    const facilityTask = await createTask(db, staffCtx, {
      title: `Facility ${uniq("scope")}`,
      facilityId,
      assigneeId: staffCtx.user.id,
    });
    const allowed = await facilityIdsFor(db, staffCtx);
    const scope = taskScope(staffCtx, allowed);
    const listed = await db.task.findMany({ where: scope });
    const ids = listed.map((t) => t.id);
    expect(ids).toContain(orgWide.id);
    expect(ids).toContain(facilityTask.id);
    const openCount = await db.task.count({ where: { ...scope, status: { not: "done" } } });
    expect(openCount).toBeGreaterThanOrEqual(2);
    const search = await db.task.findMany({
      where: { ...scope, title: { contains: "Org-wide", mode: "insensitive" } },
    });
    expect(search.map((t) => t.id)).toContain(orgWide.id);
    // Cross-org isolation still holds: another org's tasks never leak in.
    const otherOrg = await makeOrg(db);
    const otherTask = await db.task.create({
      data: { organizationId: otherOrg.id, title: `Foreign ${uniq("scope")}` },
    });
    const listedAgain = await db.task.findMany({ where: scope });
    expect(listedAgain.map((t) => t.id)).not.toContain(otherTask.id);
  });
});
