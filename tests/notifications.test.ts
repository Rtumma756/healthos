// Notifications + assignee scoping tests.
// Notifications are pointers only (never health details); assignees
// must have access to the task's facility (Phase 1 D8 fix).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import { createTask, transitionTask } from "../src/lib/services/tasks";
import { markNotificationRead, markAllNotificationsRead, unreadNotificationCount } from "../src/lib/services/notifications";
import { listAssigneesForFacility, requireAssigneeInScope } from "../src/lib/services/assignees";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let clinicId: string;
let ltcId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let clinicStaff: { id: string };
let ltcStaff: { id: string };
let manager: { id: string };

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const clinic = await db.facility.create({ data: { organizationId: orgId, name: "Notif Clinic", kind: "clinic" } });
  const ltc = await db.facility.create({ data: { organizationId: orgId, name: "Notif LTC", kind: "ltc" } });
  clinicId = clinic.id;
  ltcId = ltc.id;
  const admin = await makeUser(db, orgId, { email: `${uniq("nadmin")}@test.demo`, name: "Notif Admin" });
  clinicStaff = await makeUser(db, orgId, { email: `${uniq("nclinic")}@test.demo`, name: "Clinic Staff" });
  ltcStaff = await makeUser(db, orgId, { email: `${uniq("nltc")}@test.demo`, name: "LTC Staff" });
  manager = await makeUser(db, orgId, { email: `${uniq("nmgr")}@test.demo`, name: "Notif Manager" });
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: clinicStaff.id, facilityId: clinic.id } });
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: ltcStaff.id, facilityId: ltc.id } });
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: manager.id, facilityId: clinic.id } });
  const mgrRole = await db.role.create({ data: { organizationId: orgId, name: "Facility Manager", builtIn: false } });
  await db.userRole.create({ data: { userId: manager.id, roleId: mgrRole.id } });
  adminCtx = ctxFor(admin, ["Organization Admin"]);
});

afterAll(async () => {
  await db.$disconnect();
});

describe("notifications", () => {
  it("assigning a task notifies the assignee with a pointer, never details", async () => {
    const { id } = await createTask(db, adminCtx, {
      title: "Sensitive-sounding task title that must not leak",
      facilityId: clinicId,
      assigneeId: clinicStaff.id,
    });
    const notes = await db.notification.findMany({ where: { userId: clinicStaff.id, targetEntityId: id } });
    expect(notes).toHaveLength(1);
    expect(notes[0].text).not.toContain("Sensitive-sounding");
    expect(notes[0].targetScreen).toBe(`/app/tasks/${id}`);
  });

  it("escalating notifies the facility manager", async () => {
    const { id } = await createTask(db, adminCtx, { title: "Escalate me", facilityId: clinicId, assigneeId: clinicStaff.id });
    await transitionTask(db, adminCtx, id, "escalate", { note: "Needs a manager." });
    const notes = await db.notification.findMany({ where: { userId: manager.id, targetEntityId: id } });
    expect(notes.length).toBeGreaterThanOrEqual(1);
    expect(notes[0].text).toMatch(/escalated/i);
  });

  it("mark read / mark all read + unread count", async () => {
    const staffCtx = ctxFor({ ...clinicStaff, organizationId: orgId, email: "x@test.demo", name: "Clinic Staff", mfaEnabled: false } as never, ["Care Staff"]);
    const before = await unreadNotificationCount(db, staffCtx);
    expect(before).toBeGreaterThanOrEqual(1);
    const first = await db.notification.findFirst({ where: { userId: clinicStaff.id, read: false } });
    await markNotificationRead(db, staffCtx, first!.id);
    const afterOne = await unreadNotificationCount(db, staffCtx);
    expect(afterOne).toBe(before - 1);
    const marked = await markAllNotificationsRead(db, staffCtx);
    expect(marked).toBe(afterOne);
    expect(await unreadNotificationCount(db, staffCtx)).toBe(0);
  });

  it("a user cannot mark someone else's notification read", async () => {
    const otherCtx = ctxFor({ ...ltcStaff, organizationId: orgId, email: "y@test.demo", name: "LTC Staff", mfaEnabled: false } as never, ["Care Staff"]);
    const note = await db.notification.findFirst({ where: { userId: clinicStaff.id } });
    await expect(markNotificationRead(db, otherCtx, note!.id)).rejects.toThrow(/not found/i);
  });
});

describe("assignee scoping (D8 fix)", () => {
  it("lists only users with access to the facility — plus org admins", async () => {
    const clinicPeople = await listAssigneesForFacility(db, orgId, clinicId);
    const ids = clinicPeople.map((p) => p.id);
    expect(ids).toContain(clinicStaff.id);
    expect(ids).not.toContain(ltcStaff.id);
    const ltcPeople = await listAssigneesForFacility(db, orgId, ltcId);
    expect(ltcPeople.map((p) => p.id)).toContain(ltcStaff.id);
    expect(ltcPeople.map((p) => p.id)).not.toContain(clinicStaff.id);
    // Organisation-wide: everyone is in scope.
    const all = await listAssigneesForFacility(db, orgId, null);
    expect(all.map((p) => p.id)).toContain(clinicStaff.id);
    expect(all.map((p) => p.id)).toContain(ltcStaff.id);
  });

  it("creating a task with an out-of-facility assignee is refused server-side", async () => {
    await expect(
      createTask(db, adminCtx, { title: "Wrong facility assignee", facilityId: clinicId, assigneeId: ltcStaff.id }),
    ).rejects.toThrow(/does not have access to this facility/i);
    await requireAssigneeInScope(db, orgId, clinicStaff.id, clinicId);
  });

  it("reassigning to an out-of-facility user is refused server-side", async () => {
    const { id } = await createTask(db, adminCtx, { title: "Reassign me", facilityId: clinicId, assigneeId: clinicStaff.id });
    await expect(transitionTask(db, adminCtx, id, "reassign", { assigneeId: ltcStaff.id })).rejects.toThrow(
      /does not have access to this facility/i,
    );
    const task = await db.task.findUnique({ where: { id } });
    expect(task?.assigneeId).toBe(clinicStaff.id);
  });
});
