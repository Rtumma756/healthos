// Observation service tests (Phase 4) — create gate, review gate,
// close gate (M1 live-count), review-target math, permissions +
// facility/cross-tenant scoping, inbox observation items,
// pointer-only notifications, reporting figures. Runs against
// TEST_DATABASE_URL with throwaway orgs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor } from "./helpers";
import {
  attentionLevelFor,
  closeObservation,
  dueDateForHowSoon,
  getObservationDetail,
  listObservations,
  ltcReportFigures,
  observationReviewState,
  processReviewOverdue,
  recordObservation,
  reopenObservation,
  reviewObservation,
  reviewTargetFor,
  updateObservation,
} from "../src/lib/services/observations";
import { createTask, transitionTask } from "../src/lib/services/tasks";
import { getInboxItems } from "../src/lib/services/inbox";
import { hasPermission, PermissionDeniedError } from "../src/lib/permissions";
import { TenantAccessError } from "../src/lib/access";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let ltcId: string;
let clinicId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let managerCtx: ReturnType<typeof ctxFor>;
let clinicianCtx: ReturnType<typeof ctxFor>;
let receptionCtx: ReturnType<typeof ctxFor>;
let carestaffCtx: ReturnType<typeof ctxFor>;
let auditorCtx: ReturnType<typeof ctxFor>;
let ltcOnlyCtx: ReturnType<typeof ctxFor>;
let clinicOnlyCtx: ReturnType<typeof ctxFor>;
let noRoleCtx: ReturnType<typeof ctxFor>;
let otherOrgCtx: ReturnType<typeof ctxFor>;
let managerId: string;
let carestaffId: string;
let residentId: string;
let resident2Id: string;

async function makeResident(name: string, room: string) {
  const r = await db.ltcResidentReference.create({
    data: { organizationId: orgId, facilityId: ltcId, displayName: name, roomLabel: room, ageYears: 80 },
  });
  return r.id;
}

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const ltc = await db.facility.create({ data: { organizationId: orgId, name: "O4 LTC", kind: "ltc" } });
  ltcId = ltc.id;
  const clinic = await db.facility.create({ data: { organizationId: orgId, name: "O4 Clinic", kind: "clinic" } });
  clinicId = clinic.id;
  const admin = await makeUser(db, orgId, { name: "O4 Admin", role: "Organization Admin" });
  const manager = await makeUser(db, orgId, { name: "O4 Manager", role: "Facility Manager" });
  const clinician = await makeUser(db, orgId, { name: "O4 Clinician", role: "Clinician" });
  const reception = await makeUser(db, orgId, { name: "O4 Reception", role: "Reception" });
  const carestaff = await makeUser(db, orgId, { name: "O4 Care Staff", role: "Care Staff" });
  const auditor = await makeUser(db, orgId, { name: "O4 Auditor", role: "Auditor" });
  const ltcOnly = await makeUser(db, orgId, { name: "O4 LTC Only", role: "Care Staff" });
  const clinicOnly = await makeUser(db, orgId, { name: "O4 Clinic Only", role: "Care Staff" });
  const noRole = await makeUser(db, orgId, { name: "O4 No Role" });
  managerId = manager.id;
  carestaffId = carestaff.id;
  for (const u of [manager, clinician, reception, carestaff, auditor]) {
    await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: u.id, facilityId: ltc.id } });
  }
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: ltcOnly.id, facilityId: ltc.id } });
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: clinicOnly.id, facilityId: clinic.id } });
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  managerCtx = ctxFor(manager, ["Facility Manager"]);
  clinicianCtx = ctxFor(clinician, ["Clinician"]);
  receptionCtx = ctxFor(reception, ["Reception"]);
  carestaffCtx = ctxFor(carestaff, ["Care Staff"]);
  auditorCtx = ctxFor(auditor, ["Auditor"]);
  ltcOnlyCtx = ctxFor(ltcOnly, ["Care Staff"]);
  clinicOnlyCtx = ctxFor(clinicOnly, ["Care Staff"]);
  noRoleCtx = ctxFor(noRole, []);
  const org2 = await makeOrg(db);
  const other = await makeUser(db, org2.id, { name: "O4 Other Org", role: "Care Staff" });
  otherOrgCtx = ctxFor(other, ["Care Staff"]);
  await db.workflowTemplate.create({
    data: {
      organizationId: orgId,
      module: "ltc",
      name: "Observation follow-up",
      description: "test template",
      definition: { steps: ["recorded", "reviewed", "task-created", "assigned", "acknowledged", "completed"] },
    },
  });
  residentId = await makeResident("Test Resident One", "Room 101");
  resident2Id = await makeResident("Test Resident Two", "Room 102");
});

afterAll(async () => {
  await db.$disconnect();
});

describe("pure helpers", () => {
  it("maps How soon? to Toronto calendar days", () => {
    // A Monday morning in Toronto (EST, UTC-5): 2026-12-07 09:00 EST.
    // Stored as UTC midnight of the chosen Toronto calendar day, the
    // app's due-date convention — the day shown is the day picked.
    const now = new Date("2026-12-07T14:00:00.000Z");
    expect(dueDateForHowSoon("Today", now).toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(dueDateForHowSoon("Tomorrow", now).toISOString()).toBe("2026-12-08T00:00:00.000Z");
    // This week ends Sunday Dec 13 (Toronto).
    expect(dueDateForHowSoon("This week", now).toISOString()).toBe("2026-12-13T00:00:00.000Z");
  });

  it("derives attention from flags: fall escalates, any flag watches", () => {
    expect(attentionLevelFor(["Fall"])).toBe("escalated");
    expect(attentionLevelFor(["Mood change"])).toBe("watch");
    expect(attentionLevelFor([])).toBe("none");
  });

  it("targets fall at 4 hours and other flags at 24 hours", () => {
    const recorded = new Date("2026-12-07T09:00:00.000Z");
    expect(reviewTargetFor(["Fall"], recorded).toISOString()).toBe("2026-12-07T13:00:00.000Z");
    expect(reviewTargetFor(["Mood change"], recorded).toISOString()).toBe("2026-12-08T09:00:00.000Z");
    // Unflagged observations never sit at "recorded", so the target
    // only matters through observationReviewState, which returns
    // targetAt null and state "none" for them (covered below).
  });

  it("derives on-track / overdue review state", () => {
    const recorded = new Date("2026-12-07T09:00:00.000Z");
    const flagged = { flags: ["Mood change"], status: "recorded", recordedAt: recorded, reviewedAt: null };
    expect(observationReviewState(flagged, new Date("2026-12-07T12:00:00.000Z")).overdue).toBe(false);
    expect(observationReviewState(flagged, new Date("2026-12-08T10:00:00.000Z")).overdue).toBe(true);
    const reviewed = { ...flagged, status: "reviewed", reviewedAt: new Date("2026-12-07T10:00:00.000Z") };
    expect(observationReviewState(reviewed, new Date("2026-12-08T10:00:00.000Z")).overdue).toBe(false);
    const closed = { ...flagged, status: "closed", reviewedAt: new Date("2026-12-07T10:00:00.000Z") };
    expect(observationReviewState(closed, new Date("2026-12-08T10:00:00.000Z")).overdue).toBe(false);
    const unflagged = { flags: [], status: "recorded", recordedAt: recorded, reviewedAt: null };
    const unflaggedState = observationReviewState(unflagged, new Date("2026-12-08T10:00:00.000Z"));
    expect(unflaggedState.targetAt).toBeNull();
    expect(unflaggedState.state).toBe("none");
  });
});

describe("create gate", () => {
  it("refuses an empty observation and an unknown resident", async () => {
    await expect(
      recordObservation(db, carestaffCtx, { residentReferenceId: residentId, topics: [], note: "" }),
    ).rejects.toThrow("at least one topic or a note");
    await expect(
      recordObservation(db, carestaffCtx, { residentReferenceId: "00000000-0000-0000-0000-000000000000", topics: ["Sleep"], note: "" }),
    ).rejects.toThrow("Choose a resident first");
  });

  it("refuses Reception and role-less users", async () => {
    await expect(
      recordObservation(db, receptionCtx, { residentReferenceId: residentId, topics: ["Sleep"], note: "Slept well." }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
    await expect(
      recordObservation(db, noRoleCtx, { residentReferenceId: residentId, topics: ["Sleep"], note: "Slept well." }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
  });

  it("completes a routine unflagged observation at the recorder's confirm step", async () => {
    const { id, status } = await recordObservation(db, carestaffCtx, {
      residentReferenceId: residentId, topics: ["Sleep"], note: "Slept through the night.",
    });
    expect(status).toBe("reviewed");
    const detail = await getObservationDetail(db, managerCtx, id);
    expect(detail.observation.reviewedById).toBe(carestaffId);
    expect(detail.observation.status).toBe("reviewed");
    // The linked instance sits on the last actionable step, so the
    // close gate can pass without a review-queue entry.
    const instance = await db.workflowInstance.findUnique({ where: { id: detail.observation.workflowInstanceId! } });
    expect(instance?.currentStep).toBe("acknowledged");
    // And it never appears in the needs-review list.
    const needsReview = await listObservations(db, managerCtx, { status: "needs-review" });
    expect(needsReview.some((r) => r.id === id)).toBe(false);
  });

  it("holds a flagged observation at recorded with its instance on recorded", async () => {
    const { id, status } = await recordObservation(db, carestaffCtx, {
      residentReferenceId: residentId, topics: ["Mood"], flags: ["Mood change"], note: "Quiet at breakfast.",
    });
    expect(status).toBe("recorded");
    const detail = await getObservationDetail(db, managerCtx, id);
    expect(detail.observation.reviewedById).toBeNull();
    const instance = await db.workflowInstance.findUnique({ where: { id: detail.observation.workflowInstanceId! } });
    expect(instance?.currentStep).toBe("recorded");
    const needsReview = await listObservations(db, managerCtx, { status: "needs-review" });
    expect(needsReview.some((r) => r.id === id)).toBe(true);
  });
});

describe("review gate", () => {
  it("lets only a Manager or Admin review; no-action needs a reason", async () => {
    const { id } = await recordObservation(db, carestaffCtx, {
      residentReferenceId: resident2Id, topics: ["Eating"], flags: ["Eating much less"], note: "Ate little at lunch.",
    });
    await expect(reviewObservation(db, carestaffCtx, id, { decision: "task", reviewNote: "x" })).rejects.toBeInstanceOf(PermissionDeniedError);
    await expect(reviewObservation(db, clinicianCtx, id, { decision: "task", reviewNote: "x" })).rejects.toBeInstanceOf(PermissionDeniedError);
    await expect(reviewObservation(db, managerCtx, id, { decision: "no-action", reviewNote: "" })).rejects.toThrow("Say why no follow-up is needed");
    await reviewObservation(db, managerCtx, id, { decision: "task", reviewNote: "Offer a snack." });
    const detail = await getObservationDetail(db, managerCtx, id);
    expect(detail.observation.status).toBe("reviewed");
    expect(detail.observation.reviewedById).toBe(managerId);
    const instance = await db.workflowInstance.findUnique({ where: { id: detail.observation.workflowInstanceId! } });
    expect(instance?.currentStep).toBe("reviewed");
  });

  it("refuses to close a flagged observation before review", async () => {
    const { id } = await recordObservation(db, carestaffCtx, {
      residentReferenceId: resident2Id, topics: ["Mobility"], flags: ["Fall"], note: "Found on the floor.",
    });
    await expect(closeObservation(db, managerCtx, id)).rejects.toThrow("Review this observation first");
  });
});

describe("close gate (M1 live count)", () => {
  it("refuses close while a linked task is open, then closes once it is done", async () => {
    const { id } = await recordObservation(db, carestaffCtx, {
      residentReferenceId: residentId, topics: ["Skin"], flags: ["Skin change"], note: "Redness on heel.",
    });
    await reviewObservation(db, managerCtx, id, { decision: "task", reviewNote: "Check at the evening round." });
    const task = await createTask(db, managerCtx, {
      title: "Check skin at 8:00 p.m.",
      facilityId: ltcId,
      module: "ltc",
      assigneeId: carestaffId,
      relatedEntityType: "observation",
      relatedEntityId: id,
    });
    // Live count: 1 open of 1 — close must refuse.
    await expect(closeObservation(db, managerCtx, id)).rejects.toThrow("1 of 1");
    // Accepting the task writes an accepted event and advances the
    // instance to acknowledged.
    await transitionTask(db, carestaffCtx, task.id, "accept");
    const events = await db.taskEvent.findMany({ where: { taskId: task.id, type: "accepted" } });
    expect(events).toHaveLength(1);
    // Still open — close still refuses.
    await expect(closeObservation(db, managerCtx, id)).rejects.toThrow("1 of 1");
    await transitionTask(db, carestaffCtx, task.id, "complete", { note: "Done." });
    await closeObservation(db, managerCtx, id);
    const detail = await getObservationDetail(db, managerCtx, id);
    expect(detail.observation.status).toBe("closed");
    expect(detail.openTasks).toBe(0);
    const instance = await db.workflowInstance.findUnique({ where: { id: detail.observation.workflowInstanceId! } });
    expect(instance?.status).toBe("completed");
  });

  it("closes a no-action review with no tasks at all", async () => {
    const { id } = await recordObservation(db, carestaffCtx, {
      residentReferenceId: resident2Id, topics: ["Mood"], flags: ["Mood change"], note: "Withdrawn at breakfast.",
    });
    await reviewObservation(db, managerCtx, id, { decision: "no-action", reviewNote: "Brighter by lunch — no task." });
    await closeObservation(db, managerCtx, id);
    expect((await getObservationDetail(db, managerCtx, id)).observation.status).toBe("closed");
  });

  it("reopens a closed observation with a reason", async () => {
    const { id } = await recordObservation(db, carestaffCtx, {
      residentReferenceId: residentId, topics: ["Sleep"], note: "Slept well.",
    });
    await closeObservation(db, managerCtx, id);
    await expect(reopenObservation(db, managerCtx, id, "")).rejects.toThrow("Say why");
    await reopenObservation(db, managerCtx, id, "Family reported a restless night — re-checking.");
    expect((await getObservationDetail(db, managerCtx, id)).observation.status).toBe("reviewed");
  });
});

describe("versioned edits", () => {
  it("lets the recorder edit their own unreviewed observation; a reviewed edit is versioned", async () => {
    // A flagged observation stays "recorded" until reviewed, so the
    // recorder can still edit it (an unflagged one completes at the
    // recorder's confirm step and is "reviewed" from the start).
    const { id } = await recordObservation(db, carestaffCtx, {
      residentReferenceId: residentId, topics: ["Sleep"], flags: ["Sleep disturbance"], note: "Restless overnight.",
    });
    await updateObservation(db, carestaffCtx, id, { note: "Restless overnight, settled by 3 a.m." });
    expect((await getObservationDetail(db, managerCtx, id)).observation.note).toContain("settled by 3 a.m.");
    // Once reviewed, only a manager edit is allowed, it needs a
    // reason, and the original (as reviewed) is kept as version 1
    // with the edit itself as version 2.
    await reviewObservation(db, managerCtx, id, { decision: "no-action", reviewNote: "Settled on its own — no task." });
    await expect(updateObservation(db, carestaffCtx, id, { note: "Changed." })).rejects.toBeInstanceOf(PermissionDeniedError);
    await expect(updateObservation(db, managerCtx, id, { note: "Changed." })).rejects.toThrow("Say why");
    await updateObservation(db, managerCtx, id, { note: "Restless overnight, settled by 3 a.m. No further action.", editReason: "Added the lunchtime check." });
    const detail = await getObservationDetail(db, managerCtx, id);
    expect(detail.versions).toHaveLength(2);
    expect(detail.versions[0].versionNo).toBe(1);
    expect(detail.versions[0].note).toBe("Restless overnight, settled by 3 a.m.");
    expect(detail.versions[1].versionNo).toBe(2);
    expect(detail.versions[1].note).toBe("Restless overnight, settled by 3 a.m. No further action.");
    expect(detail.versions[1].editReason).toBe("Added the lunchtime check.");
  });
});

describe("review-overdue processing", () => {
  it("notifies managers once per overdue observation, pointer-only", async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const { id } = await recordObservation(db, carestaffCtx, {
      residentReferenceId: residentId, topics: ["Mobility"], flags: ["Mobility change"],
      note: "Needed more help to stand.", recordedAt: twoDaysAgo,
    });
    const first = await processReviewOverdue(db, adminCtx, new Date());
    expect(first.overdue).toBeGreaterThanOrEqual(1);
    expect(first.newlyNotified).toBeGreaterThanOrEqual(1);
    const second = await processReviewOverdue(db, adminCtx, new Date());
    expect(second.newlyNotified).toBe(0);
    // The notice is a pointer only — no resident name, room or flag.
    const notices = await db.notification.findMany({
      where: { organizationId: orgId, userId: managerId, kind: "warning" },
      orderBy: { createdAt: "desc" },
    });
    const notice = notices.find((n) => n.targetEntityId === id);
    expect(notice).toBeDefined();
    expect(notice!.text).not.toContain("Test Resident One");
    expect(notice!.text).not.toContain("Room 101");
    expect(notice!.text).not.toContain("Mobility");
  });

  it("notifies managers on a fall flag, pointer-only", async () => {
    const before = await db.notification.count({ where: { organizationId: orgId, userId: managerId } });
    const { id } = await recordObservation(db, carestaffCtx, {
      residentReferenceId: residentId, topics: ["Fall"], flags: ["Fall"], note: "Found on the floor.",
    });
    const after = await db.notification.findMany({
      where: { organizationId: orgId, userId: managerId },
      orderBy: { createdAt: "desc" },
    });
    expect(after.length).toBeGreaterThan(before);
    const notice = after.find((n) => n.targetEntityId === id);
    expect(notice).toBeDefined();
    expect(notice!.text).not.toContain("Test Resident One");
    expect(notice!.text).not.toContain("Room 101");
    expect(notice!.text).not.toContain("Fall");
  });
});

describe("permissions, facility and tenant scoping", () => {
  it("matches the spec §4 matrix for observations and handovers", () => {
    expect(hasPermission(["Organization Admin"], "observations", "create")).toBe(true);
    expect(hasPermission(["Facility Manager"], "observations", "approve")).toBe(true);
    expect(hasPermission(["Clinician"], "observations", "create")).toBe(true);
    expect(hasPermission(["Clinician"], "observations", "approve")).toBe(false);
    expect(hasPermission(["Care Staff"], "observations", "create")).toBe(true);
    expect(hasPermission(["Care Staff"], "observations", "approve")).toBe(false);
    expect(hasPermission(["Care Staff"], "handovers", "approve")).toBe(true);
    expect(hasPermission(["Care Staff"], "handovers", "create")).toBe(false);
    expect(hasPermission(["Reception"], "observations", "read")).toBe(true);
    expect(hasPermission(["Reception"], "observations", "create")).toBe(false);
    expect(hasPermission(["Auditor"], "observations", "read")).toBe(true);
    expect(hasPermission(["Auditor"], "observations", "create")).toBe(false);
    expect(hasPermission(["Auditor"], "handovers", "read")).toBe(true);
  });

  it("keeps a clinic-only user out of LTC and another org out entirely", async () => {
    await expect(
      recordObservation(db, clinicOnlyCtx, { residentReferenceId: residentId, topics: ["Sleep"], note: "Slept well." }),
    ).rejects.toBeInstanceOf(TenantAccessError);
    await expect(
      recordObservation(db, otherOrgCtx, { residentReferenceId: residentId, topics: ["Sleep"], note: "Slept well." }),
    ).rejects.toBeInstanceOf(TenantAccessError);
    // And the LTC list is empty for a user with no LTC access.
    expect(await listObservations(db, clinicOnlyCtx, {})).toEqual([]);
  });

  it("lets an auditor read but not record or review", async () => {
    expect((await listObservations(db, auditorCtx, {})).length).toBeGreaterThan(0);
    await expect(
      recordObservation(db, auditorCtx, { residentReferenceId: residentId, topics: ["Sleep"], note: "Slept well." }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
  });
});

describe("inbox observation items", () => {
  it("surfaces a flagged unreviewed observation as an observation item", async () => {
    const { id } = await recordObservation(db, carestaffCtx, {
      residentReferenceId: resident2Id, topics: ["Eating"], flags: ["Eating much less"], note: "Ate little.",
    });
    const items = await getInboxItems(db, managerCtx, { kind: "observation" });
    const item = items.find((i) => i.sourceId === id);
    expect(item).toBeDefined();
    expect(item!.kind).toBe("observation");
    expect(item!.href).toBe(`/app/ltc/observations/${id}`);
  });
});

describe("reporting figures", () => {
  it("derives the §2.5 figures and reconciles with the LTC lists", async () => {
    const now = new Date();
    const figures = await ltcReportFigures(db, managerCtx, "all", now);
    expect(figures.recorded).toBeGreaterThanOrEqual(1);
    expect(figures.byFacility).toHaveLength(1);
    expect(figures.byFacility[0].facilityId).toBe(ltcId);
    // Awaiting-review-now equals the needs-review list length.
    const awaiting = await listObservations(db, managerCtx, { status: "needs-review" });
    expect(figures.awaitingReviewNow).toBe(awaiting.length);
    // Escalated-open-now equals the escalated open list length.
    const escalated = await listObservations(db, managerCtx, { attention: "escalated", status: "open" });
    expect(figures.escalatedOpenNow).toBe(escalated.length);
    // % on time is a number 0–100 when any flagged observation was
    // reviewed, null when none was.
    if (figures.pctFlaggedOnTime !== null) {
      expect(figures.pctFlaggedOnTime).toBeGreaterThanOrEqual(0);
      expect(figures.pctFlaggedOnTime).toBeLessThanOrEqual(100);
    }
    // Residents needing attention now equals the distinct residents
    // on the needs-attention list.
    const attention = await listObservations(db, managerCtx, { attention: "needs-attention" });
    const distinct = new Set(attention.map((r) => r.residentName));
    expect(figures.residentsNeedingAttentionNow).toBe(distinct.size);
  });
});
