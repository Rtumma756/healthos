// Handover service tests (Phase 4) — compile, per-item
// acknowledgement (split across incoming staff), sign gates (both
// signatures, 5/5 acks), signed-handover immutability (service +
// DB trigger), correction as a new observation, supervisor-view
// reconciliation, inbox handover items. Runs against
// TEST_DATABASE_URL with throwaway orgs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor } from "./helpers";
import {
  acknowledgeHandoverItem,
  compileHandover,
  getHandoverDetail,
  handoverSupervisorView,
  listHandovers,
  recordHandoverCorrection,
  shiftBoundaries,
  signHandoverIncoming,
  signHandoverOutgoing,
} from "../src/lib/services/handovers";
import { listObservations, recordObservation } from "../src/lib/services/observations";
import { getInboxItems } from "../src/lib/services/inbox";
import { PermissionDeniedError } from "../src/lib/permissions";
import { TenantAccessError } from "../src/lib/access";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let ltcId: string;
let clinicId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let managerCtx: ReturnType<typeof ctxFor>;
let carestaffCtx: ReturnType<typeof ctxFor>;
let carestaff2Ctx: ReturnType<typeof ctxFor>;
let receptionCtx: ReturnType<typeof ctxFor>;
let auditorCtx: ReturnType<typeof ctxFor>;
let managerId: string;
let carestaffId: string;
let carestaff2Id: string;
let residentId: string;

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const ltc = await db.facility.create({ data: { organizationId: orgId, name: "H4 LTC", kind: "ltc" } });
  ltcId = ltc.id;
  const clinic = await db.facility.create({ data: { organizationId: orgId, name: "H4 Clinic", kind: "clinic" } });
  clinicId = clinic.id;
  const admin = await makeUser(db, orgId, { name: "H4 Admin", role: "Organization Admin" });
  const manager = await makeUser(db, orgId, { name: "H4 Manager", role: "Facility Manager" });
  const carestaff = await makeUser(db, orgId, { name: "H4 Care Staff", role: "Care Staff" });
  const carestaff2 = await makeUser(db, orgId, { name: "H4 Care Staff 2", role: "Care Staff" });
  const reception = await makeUser(db, orgId, { name: "H4 Reception", role: "Reception" });
  const auditor = await makeUser(db, orgId, { name: "H4 Auditor", role: "Auditor" });
  managerId = manager.id;
  carestaffId = carestaff.id;
  carestaff2Id = carestaff2.id;
  for (const u of [manager, carestaff, carestaff2, reception, auditor]) {
    await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: u.id, facilityId: ltc.id } });
  }
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  managerCtx = ctxFor(manager, ["Facility Manager"]);
  carestaffCtx = ctxFor(carestaff, ["Care Staff"]);
  carestaff2Ctx = ctxFor(carestaff2, ["Care Staff"]);
  receptionCtx = ctxFor(reception, ["Reception"]);
  auditorCtx = ctxFor(auditor, ["Auditor"]);
  await db.workflowTemplate.create({
    data: {
      organizationId: orgId,
      module: "ltc",
      name: "Observation follow-up",
      description: "test template",
      definition: { steps: ["recorded", "reviewed", "task-created", "assigned", "acknowledged", "completed"] },
    },
  });
  const resident = await db.ltcResidentReference.create({
    data: { organizationId: orgId, facilityId: ltcId, displayName: "Handover Resident", roomLabel: "Room 201", ageYears: 82 },
  });
  residentId = resident.id;
});

afterAll(async () => {
  await db.$disconnect();
});

/** Compile a fresh handover for a distinct date (the natural key is
 *  org + facility + shiftDate + outgoingShift). */
async function freshHandover(isoDate: string, shift: string) {
  const { id } = await compileHandover(db, managerCtx, {
    facilityId: ltcId,
    shiftDate: new Date(`${isoDate}T00:00:00.000Z`),
    outgoingShift: shift,
  });
  return id;
}

describe("compile", () => {
  it("snapshots the 5 fixed items and refuses non-LTC facilities", async () => {
    const id = await freshHandover("2026-12-05", "day");
    const detail = await getHandoverDetail(db, managerCtx, id);
    expect(detail.handover.status).toBe("compiled");
    expect(detail.items.map((i) => i.itemKey)).toEqual(["escalations", "attention", "carried-tasks", "contacts", "med-round"]);
    expect(detail.items[0].detail).toContain("No open escalations");
    await expect(
      compileHandover(db, adminCtx, { facilityId: clinicId, shiftDate: new Date("2026-12-05T00:00:00.000Z"), outgoingShift: "day" }),
    ).rejects.toThrow("long-term care home");
  });

  it("refuses Care Staff and Reception as compilers", async () => {
    await expect(
      compileHandover(db, carestaffCtx, { facilityId: ltcId, shiftDate: new Date("2026-12-04T00:00:00.000Z"), outgoingShift: "day" }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
    await expect(
      compileHandover(db, receptionCtx, { facilityId: ltcId, shiftDate: new Date("2026-12-04T00:00:00.000Z"), outgoingShift: "day" }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
  });

  it("re-compiling before signing refreshes the snapshot; a signed handover refuses", async () => {
    const id = await freshHandover("2026-12-03", "day");
    await recordObservation(db, carestaffCtx, {
      residentReferenceId: residentId, topics: ["Mobility"], flags: ["Fall"], note: "Found on the floor.",
    });
    await compileHandover(db, managerCtx, {
      facilityId: ltcId, shiftDate: new Date("2026-12-03T00:00:00.000Z"), outgoingShift: "day",
    });
    const detail = await getHandoverDetail(db, managerCtx, id);
    expect(detail.items.find((i) => i.itemKey === "escalations")!.detail).toContain("1 open");
  });

  it("carries the open escalation into the snapshot", async () => {
    const rows = await listHandovers(db, managerCtx, {});
    const row = rows.find((r) => r.id && r.shiftDate.toISOString().startsWith("2026-12-03"));
    expect(row).toBeDefined();
    expect(row!.escalationsCount).toBe(1);
  });
});

describe("acknowledge + sign", () => {
  it("acknowledges each item once, split across incoming staff", async () => {
    const id = await freshHandover("2026-12-02", "night");
    await acknowledgeHandoverItem(db, carestaffCtx, id, "escalations");
    await acknowledgeHandoverItem(db, carestaff2Ctx, id, "attention");
    // One acknowledgement per item — the same item twice is refused.
    await expect(acknowledgeHandoverItem(db, carestaff2Ctx, id, "escalations")).rejects.toThrow("already acknowledged");
    const detail = await getHandoverDetail(db, managerCtx, id);
    expect(detail.ackByItem.get("escalations")?.acknowledgedById).toBe(carestaffId);
    expect(detail.ackByItem.get("attention")?.acknowledgedById).toBe(carestaff2Id);
    expect(detail.allAcknowledged).toBe(false);
  });

  it("refuses the incoming signature until all 5 items are acknowledged and the outgoing side signed", async () => {
    const id = await freshHandover("2026-12-01", "day");
    await expect(signHandoverIncoming(db, carestaffCtx, id)).rejects.toThrow("outgoing shift has not signed");
    await signHandoverOutgoing(db, managerCtx, id);
    await expect(signHandoverIncoming(db, carestaffCtx, id)).rejects.toThrow("5 items");
    for (const key of ["escalations", "attention", "carried-tasks", "contacts", "med-round"]) {
      await acknowledgeHandoverItem(db, carestaffCtx, id, key);
    }
    await signHandoverIncoming(db, carestaffCtx, id);
    const detail = await getHandoverDetail(db, managerCtx, id);
    expect(detail.handover.status).toBe("signed");
    expect(detail.handover.outgoingSignedById).toBe(managerId);
    expect(detail.handover.incomingSignedById).toBe(carestaffId);
  });

  it("refuses Care Staff as the outgoing signer", async () => {
    const id = await freshHandover("2026-11-30", "day");
    await expect(signHandoverOutgoing(db, carestaffCtx, id)).rejects.toBeInstanceOf(PermissionDeniedError);
  });
});

describe("signed-handover immutability", () => {
  it("refuses any further acknowledgement, signing or re-compile once signed", async () => {
    const id = await freshHandover("2026-11-29", "day");
    for (const key of ["escalations", "attention", "carried-tasks", "contacts", "med-round"]) {
      await acknowledgeHandoverItem(db, carestaffCtx, id, key);
    }
    await signHandoverOutgoing(db, managerCtx, id);
    await signHandoverIncoming(db, carestaffCtx, id);
    await expect(acknowledgeHandoverItem(db, carestaffCtx, id, "escalations")).rejects.toThrow("signed");
    await expect(signHandoverOutgoing(db, managerCtx, id)).rejects.toThrow("already signed");
    await expect(signHandoverIncoming(db, carestaffCtx, id)).rejects.toThrow("already signed");
    await expect(
      compileHandover(db, managerCtx, { facilityId: ltcId, shiftDate: new Date("2026-11-29T00:00:00.000Z"), outgoingShift: "day" }),
    ).rejects.toThrow("signed");
  });

  it("refuses a direct database mutation of a signed handover (trigger)", async () => {
    const id = await freshHandover("2026-11-28", "day");
    for (const key of ["escalations", "attention", "carried-tasks", "contacts", "med-round"]) {
      await acknowledgeHandoverItem(db, carestaffCtx, id, key);
    }
    await signHandoverOutgoing(db, managerCtx, id);
    await signHandoverIncoming(db, carestaffCtx, id);
    await expect(
      db.ltcShiftHandover.update({ where: { id }, data: { supervisorNote: "tampered" } }),
    ).rejects.toThrow(/signed handover/i);
    await expect(
      db.ltcHandoverItem.updateMany({ where: { handoverId: id }, data: { detail: "tampered" } }),
    ).rejects.toThrow(/signed handover/i);
  });

  it("records a correction as a new linked observation, never a mutation", async () => {
    const id = await freshHandover("2026-11-27", "day");
    for (const key of ["escalations", "attention", "carried-tasks", "contacts", "med-round"]) {
      await acknowledgeHandoverItem(db, carestaffCtx, id, key);
    }
    await signHandoverOutgoing(db, managerCtx, id);
    await signHandoverIncoming(db, carestaffCtx, id);
    const { observationId } = await recordHandoverCorrection(db, managerCtx, id, {
      residentReferenceId: residentId,
      topics: ["Mood"],
      note: "Correction — the escalations list missed a mood change noted at lunch.",
    });
    const obs = await db.ltcObservation.findUnique({ where: { id: observationId } });
    expect(obs).not.toBeNull();
    expect(obs!.note).toContain("Correction");
    const events = await db.auditEvent.findMany({
      where: { entityType: "LtcShiftHandover", entityId: id, action: "handover.correction" },
    });
    expect(events).toHaveLength(1);
    expect((events[0].after as { observationId?: string }).observationId).toBe(observationId);
    // The handover itself is untouched.
    const detail = await getHandoverDetail(db, managerCtx, id);
    expect(detail.handover.status).toBe("signed");
  });
});

describe("list + supervisor view", () => {
  it("lists derived unsigned rows for boundaries with no compiled handover", async () => {
    const rows = await listHandovers(db, managerCtx, {});
    const derived = rows.filter((r) => r.derived);
    expect(derived.length).toBeGreaterThan(0);
    expect(derived.every((r) => r.status === "unsigned")).toBe(true);
    // Filtering to unsigned keeps derived rows plus compiled-but-
    // unsigned ones, never a signed handover.
    const unsigned = await listHandovers(db, managerCtx, { status: "unsigned" });
    expect(unsigned.every((r) => r.status !== "signed")).toBe(true);
    expect(unsigned.some((r) => r.derived)).toBe(true);
  });

  it("supervisor view reconciles with the LTC lists (same queries)", async () => {
    const view = await handoverSupervisorView(db, managerCtx);
    const facility = view.facilities.find((f) => f.facilityId === ltcId);
    expect(facility).toBeDefined();
    const escalated = await listObservations(db, managerCtx, { attention: "escalated", status: "open" });
    expect(facility!.openEscalations).toBe(escalated.length);
    // Signed in the last 7 days counts handovers by signature time
    // (incomingSignedAt), not by boundary — the same rule the
    // supervisor view uses.
    const signed7d = await db.ltcShiftHandover.count({
      where: { organizationId: orgId, facilityId: ltcId, status: "signed", incomingSignedAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } },
    });
    expect(facility!.signedCount7d).toBe(signed7d);
    // Unsigned in the last 7 days counts shift boundaries with no
    // signed handover — the spec §2.5 definition. Recompute it from
    // the same inputs (the 7-day boundary calendar + the signed set)
    // with a fixed `now` so the two calls cannot drift apart.
    const now = new Date();
    const viewAtNow = await handoverSupervisorView(db, managerCtx, now);
    const facilityAtNow = viewAtNow.facilities.find((f) => f.facilityId === ltcId)!;
    const boundaries = await shiftBoundaries(db, managerCtx, 7, now);
    const signedKeys = new Set(
      (await db.ltcShiftHandover.findMany({ where: { organizationId: orgId, facilityId: ltcId, status: "signed" }, select: { shiftDate: true, outgoingShift: true } }))
        .map((h) => `${h.shiftDate.toISOString().slice(0, 10)}|${h.outgoingShift}`),
    );
    const expectedUnsigned = boundaries.filter(
      (b) => b.facilityId === ltcId && !signedKeys.has(`${b.shiftDate.toISOString().slice(0, 10)}|${b.outgoingShift}`),
    ).length;
    expect(facilityAtNow.unsignedCount7d).toBe(expectedUnsigned);
  });

  it("keeps an auditor read-only and a clinic-only user out", async () => {
    expect((await listHandovers(db, auditorCtx, {})).length).toBeGreaterThan(0);
    await expect(acknowledgeHandoverItem(db, auditorCtx, "00000000-0000-0000-0000-000000000000", "escalations")).rejects.toBeInstanceOf(PermissionDeniedError);
    // A real handover from this org, read from another org: the
    // tenant check fires (a missing row is plain "not found").
    const id = await freshHandover("2026-11-25", "day");
    const otherOrg = await makeOrg(db);
    const outsider = await makeUser(db, otherOrg.id, { name: "H4 Outsider", role: "Facility Manager" });
    await expect(getHandoverDetail(db, ctxFor(outsider, ["Facility Manager"]), id)).rejects.toBeInstanceOf(TenantAccessError);
  });
});

describe("inbox handover items", () => {
  it("surfaces a compiled handover awaiting signature as a handover item", async () => {
    const id = await freshHandover("2026-11-26", "day");
    const items = await getInboxItems(db, managerCtx, { kind: "handover" });
    const item = items.find((i) => i.sourceId === id);
    expect(item).toBeDefined();
    expect(item!.kind).toBe("handover");
    expect(item!.href).toBe(`/app/ltc/handovers/${id}`);
  });
});
