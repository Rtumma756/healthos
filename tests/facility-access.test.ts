// D3 facility-access tests (Dec 10, 2026) — the fix for approved
// accounts getting a role but no facility access ("0 facilities you
// can see", 0 referrals, cannot book). Covers: the approval form's
// facility choice, the free-text request match, refusal when no
// facility is chosen or matched, the facility-assignment control for
// existing users, the approved account's scoping (facilities,
// referrals), and the full end-to-end flow through to a diary booking
// at a correct Toronto time. Runs against TEST_DATABASE_URL with
// throwaway orgs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import { facilityIdsFor } from "../src/lib/access";
import {
  approveRegistration,
  listOrganizationFacilities,
  matchFacilityRequest,
  registerAccount,
  setUserFacilities,
} from "../src/lib/services/registration";
import { listReferrals, createReferralFromDocument } from "../src/lib/services/referrals";
import {
  createAppointment,
  listAppointments,
  parseTorontoWallTime,
} from "../src/lib/services/appointments";
import { confirmDocument, createDocumentRecord, processDocument, sha256Hex } from "../src/lib/services/documents";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let riversideId: string;
let mapleGroveId: string;
let roomId: string;
let referralRiversideId: string;
let referralMapleGroveId: string;

const REFERRAL_TEXT =
  "Referral letter. Patient: Margaret Ellis. Referred to Dr. R. Patel — Cardiology. Reason: chest pain on exertion. Referring physician: Dr. A. Chen. Date: Dec 5, 2026. Reference: REF-2001.";

async function adminCtx() {
  const admin = await db.user.findFirst({
    where: { organizationId: orgId, userRoles: { some: { role: { name: "Organization Admin" } } } },
  });
  if (!admin) throw new Error("admin user missing");
  return ctxFor(admin, ["Organization Admin"]);
}

function register(facilityRequest: string) {
  return registerAccount(
    db,
    {
      name: "Priya Nair",
      email: `${uniq("fac")}@test.demo`,
      password: "correct-horse-battery-staple",
      facilityRequest,
    },
    { organizationId: orgId },
  );
}

async function makeDoc(text: string, facilityId: string, ref: string): Promise<string> {
  const effective = text.replace("REF-2001", ref);
  const bytes = Buffer.from(effective, "utf8");
  const admin = await adminCtx();
  const { id } = await createDocumentRecord(db, admin, {
    title: "Letter",
    facilityId,
    fileName: "letter.txt",
    mimeType: "text/plain",
    byteSize: bytes.length,
    sha256: sha256Hex(bytes),
    storagePath: null,
  });
  await db.$transaction((tx) => processDocument(tx, admin, id, effective, null));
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
      data: { status: "verified", reviewedById: admin.user.id, reviewedAt: new Date(), output: { ...output, fields } as never },
    });
    await db.aiProcessingJob.updateMany({ where: { documentId: id, status: "needs-review" }, data: { status: "succeeded" } });
  }
  await confirmDocument(db, admin, id);
  return id;
}

let refSeq = 5000;
function nextRef(): string {
  refSeq += 1;
  return `REF-${refSeq}`;
}

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const riverside = await db.facility.create({ data: { organizationId: orgId, name: "Riverside Clinic", kind: "clinic" } });
  riversideId = riverside.id;
  const maple = await db.facility.create({ data: { organizationId: orgId, name: "Maple Grove LTC", kind: "ltc" } });
  mapleGroveId = maple.id;
  const room = await db.location.create({ data: { organizationId: orgId, facilityId: riversideId, name: "Exam Room 1", kind: "clinic-room" } });
  roomId = room.id;
  await makeUser(db, orgId, { email: `${uniq("fac-admin")}@test.demo`, role: "Organization Admin" });
  for (const role of ["Auditor", "Reception", "Clinician"]) {
    await db.role.upsert({
      where: { organizationId_name: { organizationId: orgId, name: role } },
      update: {},
      create: { organizationId: orgId, name: role, builtIn: true },
    });
  }
  // One open referral per facility, so scoping has something to hide.
  const admin = await adminCtx();
  const docR = await makeDoc(REFERRAL_TEXT, riversideId, nextRef());
  referralRiversideId = (
    await createReferralFromDocument(db, admin, {
      documentId: docR,
      referredTo: "Dr. R. Patel — Cardiology",
      referringPhysician: "Dr. A. Chen",
      reason: "Chest pain on exertion",
    })
  ).id;
  const docM = await makeDoc(REFERRAL_TEXT, mapleGroveId, nextRef());
  referralMapleGroveId = (
    await createReferralFromDocument(db, admin, {
      documentId: docM,
      referredTo: "Dr. L. Nguyen — Orthopaedics",
      referringPhysician: "Dr. A. Chen",
      reason: "Knee pain",
      patientName: "Harold Bennett",
      patientAgeYears: 84,
    })
  ).id;
});

afterAll(async () => {
  await db.$disconnect();
});

describe("matchFacilityRequest", () => {
  it("matches exactly, case-insensitive and trimmed", async () => {
    const facilities = await listOrganizationFacilities(db, orgId);
    expect(matchFacilityRequest(facilities, "  riverside clinic  ")?.id).toBe(riversideId);
    expect(matchFacilityRequest(facilities, "RIVERSIDE CLINIC")?.id).toBe(riversideId);
  });

  it("returns null when nothing matches, or the request is empty", async () => {
    const facilities = await listOrganizationFacilities(db, orgId);
    expect(matchFacilityRequest(facilities, "Nowhere Clinic")).toBeNull();
    expect(matchFacilityRequest(facilities, "")).toBeNull();
    expect(matchFacilityRequest(facilities, null)).toBeNull();
  });

  it("returns null when the request is ambiguous (two facilities differ only by case)", async () => {
    const otherOrg = await makeOrg(db);
    await db.facility.create({ data: { organizationId: otherOrg.id, name: "Riverside Clinic", kind: "clinic" } });
    await db.facility.create({ data: { organizationId: otherOrg.id, name: "riverside clinic", kind: "clinic" } });
    const facilities = await listOrganizationFacilities(db, otherOrg.id);
    expect(facilities).toHaveLength(2);
    expect(matchFacilityRequest(facilities, "Riverside Clinic")).toBeNull();
  });
});

describe("approval grants facility access (D3)", () => {
  it("approval with a chosen facility creates the access row and audits the facility", async () => {
    const created = await register("Somewhere Else Clinic");
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const approved = await approveRegistration(db, await adminCtx(), created.userId, "Auditor", {
      facilityIds: [riversideId],
    });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.facilities).toEqual(["Riverside Clinic"]);
    const access = await db.userFacilityAccess.findMany({ where: { userId: created.userId } });
    expect(access.map((a) => a.facilityId)).toEqual([riversideId]);
    const events = await db.auditEvent.findMany({
      where: { organizationId: orgId, action: "auth.approve", entityId: created.userId },
    });
    expect(events).toHaveLength(1);
    expect((events[0]?.after as { facilities?: string[] })?.facilities).toEqual(["Riverside Clinic"]);
  });

  it("approval with no explicit choice grants the facility the free-text request matched", async () => {
    const created = await register("  maple grove ltc  ");
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const approved = await approveRegistration(db, await adminCtx(), created.userId, "Auditor");
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.facilities).toEqual(["Maple Grove LTC"]);
    const access = await db.userFacilityAccess.findMany({ where: { userId: created.userId } });
    expect(access.map((a) => a.facilityId)).toEqual([mapleGroveId]);
  });

  it("approval with no match and no chosen facility is refused — the account stays pending, never blind", async () => {
    const created = await register("Nowhere Clinic");
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const approved = await approveRegistration(db, await adminCtx(), created.userId, "Auditor");
    expect(approved.ok).toBe(false);
    if (!approved.ok) expect(approved.error).toMatch(/at least one facility/i);
    const user = await db.user.findUnique({ where: { id: created.userId } });
    expect(user?.status).toBe("pending");
    expect(await db.userFacilityAccess.count({ where: { userId: created.userId } })).toBe(0);
  });

  it("an explicitly empty facility choice is refused even when the request would match", async () => {
    const created = await register("Riverside Clinic");
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const approved = await approveRegistration(db, await adminCtx(), created.userId, "Auditor", {
      facilityIds: [],
    });
    expect(approved.ok).toBe(false);
    if (!approved.ok) expect(approved.error).toMatch(/at least one facility/i);
    const user = await db.user.findUnique({ where: { id: created.userId } });
    expect(user?.status).toBe("pending");
  });

  it("approval with an unknown facility id is refused", async () => {
    const created = await register("Riverside Clinic");
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const approved = await approveRegistration(db, await adminCtx(), created.userId, "Auditor", {
      facilityIds: ["00000000-0000-0000-0000-000000000000"],
    });
    expect(approved.ok).toBe(false);
    if (!approved.ok) expect(approved.error).toMatch(/no longer exists/i);
  });

  it("approval with several chosen facilities grants them all", async () => {
    const created = await register("Riverside Clinic");
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const approved = await approveRegistration(db, await adminCtx(), created.userId, "Auditor", {
      facilityIds: [riversideId, mapleGroveId, riversideId],
    });
    expect(approved.ok).toBe(true);
    const access = await db.userFacilityAccess.findMany({ where: { userId: created.userId } });
    expect(access.map((a) => a.facilityId).sort()).toEqual([mapleGroveId, riversideId].sort());
  });
});

describe("facility assignment for existing users (D3 repair path)", () => {
  async function approvedUser(facilityRequest: string, role = "Auditor") {
    const created = await register(facilityRequest);
    if (!created.ok) throw new Error("registration failed in test setup");
    const approved = await approveRegistration(db, await adminCtx(), created.userId, role);
    if (!approved.ok) throw new Error(`approval failed in test setup: ${approved.error}`);
    const user = await db.user.findUnique({ where: { id: created.userId } });
    if (!user) throw new Error("user missing in test setup");
    return user;
  }

  it("grants and revokes facilities, and audits before/after", async () => {
    const user = await approvedUser("Riverside Clinic");
    expect(await db.userFacilityAccess.count({ where: { userId: user.id } })).toBe(1);
    // Swap Riverside for Maple Grove.
    const swapped = await setUserFacilities(db, await adminCtx(), user.id, [mapleGroveId]);
    expect(swapped.ok).toBe(true);
    if (!swapped.ok) return;
    expect(swapped.facilities).toEqual(["Maple Grove LTC"]);
    const access = await db.userFacilityAccess.findMany({ where: { userId: user.id } });
    expect(access.map((a) => a.facilityId)).toEqual([mapleGroveId]);
    const events = await db.auditEvent.findMany({
      where: { organizationId: orgId, action: "users.facilities", entityId: user.id },
      orderBy: { createdAt: "asc" },
    });
    expect(events).toHaveLength(1);
    expect((events[0]?.before as { facilities?: string[] })?.facilities).toEqual(["Riverside Clinic"]);
    expect((events[0]?.after as { facilities?: string[] })?.facilities).toEqual(["Maple Grove LTC"]);
    // Revoke everything: explicit, audited, zero rows left.
    const revoked = await setUserFacilities(db, await adminCtx(), user.id, []);
    expect(revoked.ok).toBe(true);
    expect(await db.userFacilityAccess.count({ where: { userId: user.id } })).toBe(0);
  });

  it("a non-admin cannot change facility access", async () => {
    const user = await approvedUser("Riverside Clinic");
    const clinician = await makeUser(db, orgId, { role: "Clinician" });
    await expect(
      setUserFacilities(db, ctxFor(clinician, ["Clinician"]), user.id, [mapleGroveId]),
    ).rejects.toThrow(/does not allow|Permission denied/i);
  });

  it("a pending account cannot be given facilities — approve it first", async () => {
    const created = await register("Riverside Clinic");
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const result = await setUserFacilities(db, await adminCtx(), created.userId, [riversideId]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/Approve the account first/i);
  });

  it("an unknown facility id is refused", async () => {
    const user = await approvedUser("Riverside Clinic");
    const result = await setUserFacilities(db, await adminCtx(), user.id, ["00000000-0000-0000-0000-000000000000"]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/no longer exists/i);
  });
});

describe("approved account can see its facility and book (D3 end to end)", () => {
  it("register → approve as Reception with a facility → referrals visible → diary booking at the right Toronto time", async () => {
    const created = await register("Riverside Clinic");
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const approved = await approveRegistration(db, await adminCtx(), created.userId, "Reception", {
      facilityIds: [riversideId],
    });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;

    const user = await db.user.findUnique({ where: { id: created.userId } });
    if (!user) throw new Error("user missing");
    const userCtx = ctxFor(user, ["Reception"]);

    // Scoping: the account sees Riverside only — the D3 symptom is gone.
    expect(await facilityIdsFor(db, userCtx)).toEqual([riversideId]);
    const referrals = await listReferrals(db, userCtx, {});
    expect(referrals.map((r) => r.id)).toContain(referralRiversideId);
    expect(referrals.map((r) => r.id)).not.toContain(referralMapleGroveId);

    // Booking: 1:00 p.m. Toronto on Dec 18, 2026 (EST) stores 18:00Z.
    const scheduledAt = parseTorontoWallTime("2026-12-18T13:00");
    expect(scheduledAt?.toISOString()).toBe("2026-12-18T18:00:00.000Z");
    const now = new Date("2026-12-10T12:00:00-05:00");
    const { id: appointmentId } = await createAppointment(db, userCtx, {
      referralId: referralRiversideId,
      specialistName: "Dr. R. Patel — Cardiology",
      scheduledAt: scheduledAt!,
      durationMinutes: 30,
      locationId: roomId,
    }, now);
    const stored = await db.clinicAppointmentReference.findUnique({ where: { id: appointmentId } });
    expect(stored?.scheduledAt.toISOString()).toBe("2026-12-18T18:00:00.000Z");
    const day = await listAppointments(db, userCtx, { view: "day", date: "2026-12-18" }, now);
    expect(day.rows.map((r) => r.id)).toContain(appointmentId);
    const row = day.rows.find((r) => r.id === appointmentId);
    expect(row?.scheduledAt.toISOString()).toBe("2026-12-18T18:00:00.000Z");
    expect(row?.facilityName).toBe("Riverside Clinic");
  });
});
