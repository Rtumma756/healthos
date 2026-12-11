// Residents service tests — unified clinic-patient + LTC-resident
// list, type/facility filters, detail linked records resolving to
// real rows, tenant + facility isolation, and the hard boundary:
// name + room + age only — no date of birth, no health-card number,
// no chart number anywhere on the screens or in the service output.
// Runs against TEST_DATABASE_URL with throwaway orgs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { testDb, makeOrg, makeUser, ctxFor } from "./helpers";
import {
  getResidentDetail,
  listResidents,
  provenanceSourceSystem,
} from "../src/lib/services/residents";
import { hasPermission, PermissionDeniedError } from "../src/lib/permissions";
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
let clinicOnlyCtx: ReturnType<typeof ctxFor>;
let noRoleCtx: ReturnType<typeof ctxFor>;
let otherOrgCtx: ReturnType<typeof ctxFor>;
let patientOneId: string;
let patientTwoId: string;
let residentOneId: string;
let residentTwoId: string;
let referralId: string;
let appointmentId: string;
let observationId: string;
let handoverId: string;

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const clinic = await db.facility.create({ data: { organizationId: orgId, name: "R2 Clinic", kind: "clinic" } });
  clinicId = clinic.id;
  const ltc = await db.facility.create({ data: { organizationId: orgId, name: "R2 LTC", kind: "ltc" } });
  ltcId = ltc.id;

  const admin = await makeUser(db, orgId, { name: "R2 Admin", role: "Organization Admin" });
  const manager = await makeUser(db, orgId, { name: "R2 Manager", role: "Facility Manager" });
  const clinician = await makeUser(db, orgId, { name: "R2 Clinician", role: "Clinician" });
  const reception = await makeUser(db, orgId, { name: "R2 Reception", role: "Reception" });
  const carestaff = await makeUser(db, orgId, { name: "R2 Care Staff", role: "Care Staff" });
  const auditor = await makeUser(db, orgId, { name: "R2 Auditor", role: "Auditor" });
  const ltcOnly = await makeUser(db, orgId, { name: "R2 LTC Only", role: "Care Staff" });
  const clinicOnly = await makeUser(db, orgId, { name: "R2 Clinic Only", role: "Care Staff" });
  const noRole = await makeUser(db, orgId, { name: "R2 No Role" });
  for (const u of [manager, clinician, reception, carestaff]) {
    for (const f of [clinic.id, ltc.id]) {
      await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: u.id, facilityId: f } });
    }
  }
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: ltcOnly.id, facilityId: ltc.id } });
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: clinicOnly.id, facilityId: clinic.id } });
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  managerCtx = ctxFor(manager, ["Facility Manager"]);
  clinicianCtx = ctxFor(clinician, ["Clinician"]);
  receptionCtx = ctxFor(reception, ["Reception"]);
  auditorCtx = ctxFor(auditor, ["Auditor"]);
  ltcOnlyCtx = ctxFor(ltcOnly, ["Care Staff"]);
  clinicOnlyCtx = ctxFor(clinicOnly, ["Care Staff"]);
  noRoleCtx = ctxFor(noRole, []);
  const org2 = await makeOrg(db);
  const other = await makeUser(db, org2.id, { name: "R2 Other Org", role: "Care Staff" });
  otherOrgCtx = ctxFor(other, ["Care Staff"]);

  const p1 = await db.clinicPatientReference.create({
    data: {
      organizationId: orgId, facilityId: clinic.id, displayName: "Test Patient One", ageYears: 67,
      externalId: "NV-TEST-1",
      provenance: { sourceSystem: "Northview EMR (simulated)", externalId: "NV-TEST-1" },
    },
  });
  patientOneId = p1.id;
  // Org-level patient (no facility yet) — must still list, like an
  // org-wide task (taskScope shape: IN never matches NULL).
  const p2 = await db.clinicPatientReference.create({
    data: { organizationId: orgId, facilityId: null, displayName: "Test Patient Two", ageYears: null },
  });
  patientTwoId = p2.id;
  const r1 = await db.ltcResidentReference.create({
    data: {
      organizationId: orgId, facilityId: ltc.id, displayName: "Test Resident One",
      roomLabel: "Room 101", ageYears: 84, externalId: "MG-TEST-1",
      provenance: { sourceSystem: "Maple Grove Care Records (simulated)", externalId: "MG-TEST-1" },
    },
  });
  residentOneId = r1.id;
  const r2 = await db.ltcResidentReference.create({
    data: { organizationId: orgId, facilityId: ltc.id, displayName: "Test Resident Two", roomLabel: "Room 102", ageYears: 79 },
  });
  residentTwoId = r2.id;

  const doc = await db.document.create({
    data: { organizationId: orgId, facilityId: clinic.id, title: "Referral letter — Test Patient One", classification: "referral", status: "verified" },
  });
  const referral = await db.clinicReferral.create({
    data: {
      organizationId: orgId, facilityId: clinic.id, referenceNo: "REF-TEST-1",
      patientReferenceId: patientOneId, documentId: doc.id,
      referredTo: "Dr. T. Test — Cardiology", referringPhysician: "Dr. A. Chen",
      reason: "Chest pain on exertion", urgency: "routine",
      referralDate: new Date("2026-12-05T00:00:00.000Z"), targetDate: new Date("2026-12-19T00:00:00.000Z"),
      status: "open", stageEnteredAt: new Date("2026-12-05T00:00:00.000Z"),
    },
  });
  referralId = referral.id;
  await db.referralFollowUp.create({
    data: { organizationId: orgId, referralId, type: "Called the specialist's office", note: "Called — referral received.", recordedById: reception.id, at: new Date("2026-12-06T10:00:00.000Z") },
  });
  const appt = await db.clinicAppointmentReference.create({
    data: {
      organizationId: orgId, referralId, specialistName: "Dr. T. Test — Cardiology",
      scheduledAt: new Date("2026-12-16T15:30:00.000Z"), location: "Cardiology clinic", status: "booked", createdById: reception.id,
    },
  });
  appointmentId = appt.id;

  const obs = await db.ltcObservation.create({
    data: {
      organizationId: orgId, facilityId: ltc.id, residentReferenceId: residentOneId,
      topics: ["Mobility"], flags: [], attentionLevel: "none", note: "Walked to the lounge unaided.",
      recordedById: carestaff.id, recordedAt: new Date("2026-12-07T09:20:00.000Z"), status: "reviewed",
      reviewedById: manager.id, reviewedAt: new Date("2026-12-07T10:00:00.000Z"),
    },
  });
  observationId = obs.id;
  const handover = await db.ltcShiftHandover.create({
    data: {
      organizationId: orgId, facilityId: ltc.id, shiftDate: new Date("2026-12-06T00:00:00.000Z"),
      outgoingShift: "day", incomingShift: "night", boundaryAt: new Date("2026-12-07T00:00:00.000Z"),
      status: "compiled", compiledById: manager.id, compiledAt: new Date("2026-12-06T23:45:00.000Z"),
    },
  });
  handoverId = handover.id;
  await db.ltcHandoverItem.create({
    data: {
      organizationId: orgId, handoverId, itemKey: "attention", title: "Residents needing attention",
      detail: "1 resident needs attention — Test Resident One (mobility).",
      linkedObservationIds: [observationId], linkedTaskIds: [], sortOrder: 2,
    },
  });
});

afterAll(async () => {
  await db.$disconnect();
});

describe("unified resident list", () => {
  it("renders both clinic patients and LTC residents", async () => {
    const rows = await listResidents(db, adminCtx);
    expect(rows.map((r) => r.displayName).sort()).toEqual([
      "Test Patient One",
      "Test Patient Two",
      "Test Resident One",
      "Test Resident Two",
    ]);
    expect(rows.filter((r) => r.kind === "clinic")).toHaveLength(2);
    expect(rows.filter((r) => r.kind === "ltc")).toHaveLength(2);
    const resident = rows.find((r) => r.id === residentOneId)!;
    expect(resident.roomLabel).toBe("Room 101");
    expect(resident.ageYears).toBe(84);
    expect(resident.observationsCount).toBe(1);
    expect(resident.handoversCount).toBe(1);
    const patient = rows.find((r) => r.id === patientOneId)!;
    expect(patient.roomLabel).toBeNull();
    expect(patient.referralsCount).toBe(1);
  });

  it("type filter shows clinic patients only / LTC residents only", async () => {
    const clinic = await listResidents(db, adminCtx, { type: "clinic" });
    expect(clinic.map((r) => r.displayName).sort()).toEqual(["Test Patient One", "Test Patient Two"]);
    expect(clinic.every((r) => r.kind === "clinic")).toBe(true);
    const ltc = await listResidents(db, adminCtx, { type: "ltc" });
    expect(ltc.map((r) => r.displayName).sort()).toEqual(["Test Resident One", "Test Resident Two"]);
    expect(ltc.every((r) => r.kind === "ltc")).toBe(true);
  });

  it("facility filter narrows to that facility", async () => {
    const atLtc = await listResidents(db, adminCtx, { facilityId: ltcId });
    expect(atLtc.map((r) => r.displayName).sort()).toEqual(["Test Resident One", "Test Resident Two"]);
    const atClinic = await listResidents(db, adminCtx, { facilityId: clinicId });
    // The org-level patient has no facility, so a facility filter
    // correctly excludes it.
    expect(atClinic.map((r) => r.displayName)).toEqual(["Test Patient One"]);
  });

  it("search matches name, room and facility", async () => {
    expect((await listResidents(db, adminCtx, { q: "resident one" })).map((r) => r.id)).toEqual([residentOneId]);
    expect((await listResidents(db, adminCtx, { q: "Room 102" })).map((r) => r.id)).toEqual([residentTwoId]);
    expect((await listResidents(db, adminCtx, { q: "R2 LTC" })).map((r) => r.id).sort()).toEqual(
      [residentOneId, residentTwoId].sort(),
    );
  });

  it("no-role user sees nothing", async () => {
    expect(await listResidents(db, noRoleCtx)).toEqual([]);
  });
});

describe("resident detail — linked records resolve to real rows", () => {
  it("clinic patient links to their real referral and appointment", async () => {
    const detail = await getResidentDetail(db, adminCtx, patientOneId);
    expect(detail?.kind).toBe("clinic");
    if (detail?.kind !== "clinic") return;
    expect(detail.displayName).toBe("Test Patient One");
    expect(detail.referrals).toHaveLength(1);
    const ref = detail.referrals[0];
    expect(ref.id).toBe(referralId);
    expect(ref.referenceNo).toBe("REF-TEST-1");
    expect(ref.followUpsCount).toBe(1);
    // The link target exists in the database.
    const refRow = await db.clinicReferral.findUnique({ where: { id: ref.id } });
    expect(refRow).not.toBeNull();
    expect(refRow?.patientReferenceId).toBe(patientOneId);
    expect(detail.appointments).toHaveLength(1);
    const appt = detail.appointments[0];
    expect(appt.id).toBe(appointmentId);
    expect(appt.referralReferenceNo).toBe("REF-TEST-1");
    const apptRow = await db.clinicAppointmentReference.findUnique({ where: { id: appt.id } });
    expect(apptRow).not.toBeNull();
    expect(apptRow?.referralId).toBe(referralId);
  });

  it("LTC resident links to their real observation and handover", async () => {
    const detail = await getResidentDetail(db, managerCtx, residentOneId);
    expect(detail?.kind).toBe("ltc");
    if (detail?.kind !== "ltc") return;
    expect(detail.displayName).toBe("Test Resident One");
    expect(detail.roomLabel).toBe("Room 101");
    expect(detail.observations).toHaveLength(1);
    expect(detail.observations[0].id).toBe(observationId);
    const obsRow = await db.ltcObservation.findUnique({ where: { id: detail.observations[0].id } });
    expect(obsRow).not.toBeNull();
    expect(obsRow?.residentReferenceId).toBe(residentOneId);
    expect(detail.handovers).toHaveLength(1);
    expect(detail.handovers[0].id).toBe(handoverId);
    const handoverRow = await db.ltcShiftHandover.findUnique({ where: { id: detail.handovers[0].id } });
    expect(handoverRow).not.toBeNull();
    const items = await db.ltcHandoverItem.findMany({ where: { handoverId } });
    expect(items.some((i) => i.linkedObservationIds.includes(observationId))).toBe(true);
  });

  it("a resident with no linked records shows empty lists, not an error", async () => {
    const detail = await getResidentDetail(db, adminCtx, residentTwoId);
    expect(detail?.kind).toBe("ltc");
    if (detail?.kind !== "ltc") return;
    expect(detail.observations).toEqual([]);
    expect(detail.handovers).toEqual([]);
    const patient = await getResidentDetail(db, adminCtx, patientTwoId);
    expect(patient?.kind).toBe("clinic");
    if (patient?.kind !== "clinic") return;
    expect(patient.referrals).toEqual([]);
    expect(patient.appointments).toEqual([]);
  });

  it("unknown id returns null", async () => {
    expect(await getResidentDetail(db, adminCtx, "00000000-0000-0000-0000-000000000000")).toBeNull();
  });
});

describe("tenant + facility isolation", () => {
  it("cross-organisation access is denied (list empty, detail refused)", async () => {
    expect(await listResidents(db, otherOrgCtx)).toEqual([]);
    await expect(getResidentDetail(db, otherOrgCtx, patientOneId)).rejects.toThrow(TenantAccessError);
    await expect(getResidentDetail(db, otherOrgCtx, residentOneId)).rejects.toThrow(TenantAccessError);
  });

  it("a user with LTC access only never sees a clinic-assigned patient", async () => {
    const rows = await listResidents(db, ltcOnlyCtx);
    // The org-level patient (no facility yet) is org-visible by the
    // codebase rule (requireFacilityAccess allows facilityId NULL —
    // same as org-wide tasks); the clinic-assigned patient is not.
    expect(rows.map((r) => r.displayName).sort()).toEqual([
      "Test Patient Two",
      "Test Resident One",
      "Test Resident Two",
    ]);
    await expect(getResidentDetail(db, ltcOnlyCtx, patientOneId)).rejects.toThrow(TenantAccessError);
    const orgLevel = await getResidentDetail(db, ltcOnlyCtx, patientTwoId);
    expect(orgLevel?.displayName).toBe("Test Patient Two");
    const ok = await getResidentDetail(db, ltcOnlyCtx, residentOneId);
    expect(ok?.displayName).toBe("Test Resident One");
  });

  it("a user with clinic access only sees clinic patients, never LTC residents", async () => {
    const rows = await listResidents(db, clinicOnlyCtx);
    expect(rows.map((r) => r.displayName).sort()).toEqual(["Test Patient One", "Test Patient Two"]);
    await expect(getResidentDetail(db, clinicOnlyCtx, residentOneId)).rejects.toThrow(TenantAccessError);
  });

  it("detail without the read permission is refused", async () => {
    await expect(getResidentDetail(db, noRoleCtx, patientOneId)).rejects.toThrow(PermissionDeniedError);
  });
});

describe("residents permission (read-only resource)", () => {
  it("every role may read residents; nobody may create or update them", () => {
    for (const role of ["Organization Admin", "Facility Manager", "Clinician", "Care Staff", "Reception", "Auditor"]) {
      expect(hasPermission([role], "residents", "read")).toBe(true);
    }
    for (const role of ["Facility Manager", "Clinician", "Care Staff", "Reception", "Auditor"]) {
      expect(hasPermission([role], "residents", "create")).toBe(false);
      expect(hasPermission([role], "residents", "update")).toBe(false);
    }
    expect(hasPermission([], "residents", "read")).toBe(false);
  });
});

describe("hard boundary: name + room + age only", () => {
  const FORBIDDEN_KEYS = ["dateofbirth", "dob", "healthcard", "health_card", "chartnumber", "chart_number", "externalid"];
  const LIST_KEYS = ["id", "kind", "displayName", "ageYears", "roomLabel", "facilityId", "facilityName", "referralsCount", "observationsCount", "handoversCount"];

  it("list rows carry only the allowed fields — no DOB, health-card, chart or source-system id", async () => {
    const rows = await listResidents(db, adminCtx);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual([...LIST_KEYS].sort());
      const blob = JSON.stringify(row).toLowerCase();
      for (const k of FORBIDDEN_KEYS) expect(blob).not.toContain(k);
    }
    // The stored source-system ids never leak into the output.
    expect(JSON.stringify(rows)).not.toContain("NV-TEST-1");
    expect(JSON.stringify(rows)).not.toContain("MG-TEST-1");
  });

  it("detail output carries only the allowed fields", async () => {
    for (const id of [patientOneId, residentOneId]) {
      const detail = await getResidentDetail(db, adminCtx, id);
      const blob = JSON.stringify(detail).toLowerCase();
      for (const k of FORBIDDEN_KEYS) expect(blob).not.toContain(k);
      expect(blob).not.toContain("nv-test-1");
      expect(blob).not.toContain("mg-test-1");
    }
  });

  it("the service never selects a forbidden field identifier", () => {
    const src = readFileSync(join(process.cwd(), "src/lib/services/residents.ts"), "utf8");
    expect(src).not.toMatch(/\b(dateOfBirth|healthCard|chartNumber|date_of_birth|health_card|chart_number)\b/i);
    // The boundary itself is stated in the file header (wrapped over
    // two comment lines).
    expect(src).toContain("no date of birth, no health-card number, no");
    expect(src).toContain("chart number, no clinical fields are stored");
  });

  it("both screens state the boundary in plain words", () => {
    const note =
      "No date of birth, health-card number or chart number is stored or shown here.";
    const listSrc = readFileSync(join(process.cwd(), "src/app/app/residents/page.tsx"), "utf8");
    const detailSrc = readFileSync(join(process.cwd(), "src/app/app/residents/[id]/page.tsx"), "utf8");
    // Both pages render the one shared constant — they cannot drift.
    expect(listSrc).toContain("RESIDENTS_BOUNDARY_NOTE");
    expect(detailSrc).toContain("RESIDENTS_BOUNDARY_NOTE");
    expect(listSrc).toContain("Not the clinical record.");
    expect(detailSrc).toContain("Not the clinical record.");
    const serviceSrc = readFileSync(join(process.cwd(), "src/lib/services/residents.ts"), "utf8");
    expect(serviceSrc).toContain("HealthOS is not the clinical record");
    expect(serviceSrc).toContain(note);
  });

  it("provenance exposes the source system name only, never the source-system id", () => {
    expect(provenanceSourceSystem({ sourceSystem: "Northview EMR (simulated)", externalId: "NV-1" })).toBe(
      "Northview EMR (simulated)",
    );
    expect(provenanceSourceSystem(null)).toBeNull();
    expect(provenanceSourceSystem({})).toBeNull();
    expect(provenanceSourceSystem({ sourceSystem: 42 })).toBeNull();
  });
});

describe("all roles can open the list", () => {
  it("manager, clinician, reception and auditor all see residents at their facilities", async () => {
    for (const ctx of [managerCtx, clinicianCtx, receptionCtx, auditorCtx]) {
      const rows = await listResidents(db, ctx);
      expect(rows.length).toBeGreaterThan(0);
    }
  });
});
