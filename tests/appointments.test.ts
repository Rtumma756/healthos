// Booking diary tests (Dec 10, 2026 — full diary, reversing the Phase 3
// record-only decision): pure overlap / Toronto-day / diary-range math;
// conflict detection (specialist, room, patient — all blocked with
// plain-words errors); create from a referral; edit + reschedule;
// status transitions (admin-recorded only); day/week/month lists;
// room assignment + room availability; tenant + facility isolation.
// Runs against TEST_DATABASE_URL with throwaway orgs.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import {
  APPOINTMENT_STATUSES,
  appointmentsOverlap,
  createAppointment,
  dayRoomAvailability,
  diaryRange,
  endOfAppointment,
  findAppointmentConflicts,
  formatSlotTime,
  getAppointmentDetail,
  listAppointments,
  listRooms,
  parseDiaryDate,
  parseTorontoWallTime,
  setAppointmentStatus,
  todayToronto,
  torontoDayBounds,
  updateAppointment,
} from "../src/lib/services/appointments";
import { cancelReferral, createReferralFromDocument, recordFollowUp } from "../src/lib/services/referrals";
import { confirmDocument, createDocumentRecord, processDocument, sha256Hex } from "../src/lib/services/documents";
import { PermissionDeniedError } from "../src/lib/permissions";
import { TenantAccessError } from "../src/lib/access";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let clinicId: string;
let clinic2Id: string;
let ltcId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let managerCtx: ReturnType<typeof ctxFor>;
let receptionCtx: ReturnType<typeof ctxFor>;
let clinicianCtx: ReturnType<typeof ctxFor>;
let ltcOnlyCtx: ReturnType<typeof ctxFor>;
let noRoleCtx: ReturnType<typeof ctxFor>;
let otherOrgCtx: ReturnType<typeof ctxFor>;
let room3Id: string;
let frontDeskId: string;
let unit2bId: string;
let clinic2RoomId: string;
let referralAId: string;
let referralBId: string;
let referralC2Id: string;

const REFERRAL_TEXT =
  "Referral letter. Patient: Margaret Ellis. Referred to Dr. R. Patel — Cardiology. Reason: chest pain on exertion. Referring physician: Dr. A. Chen. Date: Dec 5, 2026. Reference: REF-2001.";

async function makeDoc(text: string, facilityId: string, ref?: string): Promise<string> {
  const effective = ref ? text.replace("REF-2001", ref) : text;
  const bytes = Buffer.from(effective, "utf8");
  const { id } = await createDocumentRecord(db, adminCtx, {
    title: "Letter",
    facilityId,
    fileName: "letter.txt",
    mimeType: "text/plain",
    byteSize: bytes.length,
    sha256: sha256Hex(bytes),
    storagePath: null,
  });
  await db.$transaction((tx) => processDocument(tx, adminCtx, id, effective, null));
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
      data: { status: "verified", reviewedById: adminCtx.user.id, reviewedAt: new Date(), output: { ...output, fields } as never },
    });
    await db.aiProcessingJob.updateMany({ where: { documentId: id, status: "needs-review" }, data: { status: "succeeded" } });
  }
  await confirmDocument(db, adminCtx, id);
  return id;
}

let refSeq = 3000;
function nextRef(): string {
  refSeq += 1;
  return `REF-${refSeq}`;
}

async function makeReferral(docId: string, overrides: Record<string, unknown> = {}) {
  return createReferralFromDocument(db, adminCtx, {
    documentId: docId,
    referredTo: "Dr. R. Patel — Cardiology",
    referringPhysician: "Dr. A. Chen",
    reason: "Chest pain on exertion",
    ...overrides,
  });
}

/** Dec 16, 2026 10:30 a.m. Toronto — a future slot for every booking test. */
function slot(day = 16, hour = 10, minute = 30): Date {
  return new Date(`2026-12-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00-05:00`);
}

beforeAll(async () => {
  // Date-rot guard (Dec 26, 2026): fixtures are pinned to Dec 2026;
  // freeze only Date (timers/DB stay real) so "future slot"/SLA
  // assertions do not rot as wall-clock passes the fixture dates.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00-05:00"));
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const clinic = await db.facility.create({ data: { organizationId: orgId, name: "Diary Clinic", kind: "clinic" } });
  clinicId = clinic.id;
  const clinic2 = await db.facility.create({ data: { organizationId: orgId, name: "Diary Clinic 2", kind: "clinic" } });
  clinic2Id = clinic2.id;
  const ltc = await db.facility.create({ data: { organizationId: orgId, name: "Diary LTC", kind: "ltc" } });
  ltcId = ltc.id;
  const room3 = await db.location.create({ data: { organizationId: orgId, facilityId: clinicId, name: "Exam Room 3", kind: "clinic-room" } });
  room3Id = room3.id;
  const front = await db.location.create({ data: { organizationId: orgId, facilityId: clinicId, name: "Front Desk", kind: "room" } });
  frontDeskId = front.id;
  const unit = await db.location.create({ data: { organizationId: orgId, facilityId: clinicId, name: "Unit 2B", kind: "unit" } });
  unit2bId = unit.id;
  const c2room = await db.location.create({ data: { organizationId: orgId, facilityId: clinic2Id, name: "Exam Room 1", kind: "clinic-room" } });
  clinic2RoomId = c2room.id;

  const admin = await makeUser(db, orgId, { name: "Diary Admin", role: "Organization Admin" });
  const manager = await makeUser(db, orgId, { name: "Diary Manager", role: "Facility Manager" });
  const reception = await makeUser(db, orgId, { name: "Diary Reception", role: "Reception" });
  const clinician = await makeUser(db, orgId, { name: "Diary Clinician", role: "Clinician" });
  const ltcOnly = await makeUser(db, orgId, { name: "Diary LTC Only", role: "Care Staff" });
  const noRole = await makeUser(db, orgId, { name: "Diary No Role" });
  for (const u of [manager, reception, clinician]) {
    await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: u.id, facilityId: clinic.id } });
  }
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: ltcOnly.id, facilityId: ltc.id } });
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  managerCtx = ctxFor(manager, ["Facility Manager"]);
  receptionCtx = ctxFor(reception, ["Reception"]);
  clinicianCtx = ctxFor(clinician, ["Clinician"]);
  ltcOnlyCtx = ctxFor(ltcOnly, ["Care Staff"]);
  noRoleCtx = ctxFor(noRole, []);
  const otherOrg = await makeOrg(db);
  const otherAdmin = await makeUser(db, otherOrg.id, { name: "Other Admin", role: "Organization Admin" });
  otherOrgCtx = ctxFor(otherAdmin, ["Organization Admin"]);

  // Two open referrals in clinic 1 (different patients, different
  // specialists) and one in clinic 2.
  const docA = await makeDoc(REFERRAL_TEXT, clinicId, nextRef());
  referralAId = (await makeReferral(docA)).id;
  const docB = await makeDoc(REFERRAL_TEXT, clinicId, nextRef());
  referralBId = (
    await makeReferral(docB, {
      referredTo: "Dr. L. Nguyen — Orthopaedics",
      reason: "Knee pain",
      patientName: "Harold Bennett",
      patientAgeYears: 84,
    })
  ).id;
  const docC = await makeDoc(REFERRAL_TEXT, clinic2Id, nextRef());
  referralC2Id = (
    await makeReferral(docC, {
      referredTo: "Dr. S. Wong — Dermatology",
      reason: "Rash",
      patientName: "Susan Okafor",
      patientAgeYears: 81,
    })
  ).id;
});

afterAll(async () => {
  vi.useRealTimers();
  await db.$disconnect();
});

describe("pure diary math", () => {
  it("overlaps intersecting slots but not back-to-back ones", () => {
    const a = new Date("2026-12-16T10:30:00-05:00");
    const b = new Date("2026-12-16T10:45:00-05:00");
    const c = new Date("2026-12-16T11:00:00-05:00");
    expect(appointmentsOverlap(a, 30, b, 30)).toBe(true);
    expect(appointmentsOverlap(a, 30, c, 30)).toBe(false); // ends exactly when the next starts
    expect(appointmentsOverlap(a, 60, c, 30)).toBe(true); // 10:30–11:30 vs 11:00–11:30
    expect(appointmentsOverlap(a, 61, c, 30)).toBe(true);
    expect(appointmentsOverlap(b, 30, a, 30)).toBe(true);
    expect(endOfAppointment(a, 30).toISOString()).toBe("2026-12-16T16:00:00.000Z");
  });

  it("bounds a Toronto day at midnight Toronto time (EST in Dec, EDT in Jul)", () => {
    const dec = torontoDayBounds("2026-12-16");
    expect(dec.from.toISOString()).toBe("2026-12-16T05:00:00.000Z");
    expect(dec.to.toISOString()).toBe("2026-12-17T05:00:00.000Z");
    const jul = torontoDayBounds("2026-07-16");
    expect(jul.from.toISOString()).toBe("2026-07-16T04:00:00.000Z");
    expect(jul.to.toISOString()).toBe("2026-07-17T04:00:00.000Z");
  });

  it("ranges day / week (Sun–Sat) / month and parses diary dates", () => {
    const day = diaryRange("day", "2026-12-16");
    expect(day.startDate).toBe("2026-12-16");
    expect(day.label).toContain("December 16");
    const week = diaryRange("week", "2026-12-16"); // Wednesday
    expect(week.startDate).toBe("2026-12-13"); // Sunday
    expect(week.endDate).toBe("2026-12-19"); // Saturday
    const month = diaryRange("month", "2026-12-16");
    expect(month.startDate).toBe("2026-12-01");
    expect(month.endDate).toBe("2026-12-31");
    expect(month.label).toBe("December 2026");
    expect(parseDiaryDate("2026-12-16")).toBe("2026-12-16");
    expect(parseDiaryDate("2026-02-30")).toBeNull();
    expect(parseDiaryDate("not a date")).toBeNull();
    expect(parseDiaryDate(undefined)).toBeNull();
    expect(todayToronto(new Date("2026-12-10T23:30:00-05:00"))).toBe("2026-12-10");
  });

  it("parses bare datetime-local values as Toronto wall time (D1 regression)", () => {
    // December is EST (UTC-5): typed 13:00 stores 18:00Z, displays 1:00 p.m.
    const dec = parseTorontoWallTime("2026-12-16T13:00");
    expect(dec?.toISOString()).toBe("2026-12-16T18:00:00.000Z");
    expect(dec ? formatSlotTime(dec) : null).toBe("1:00 p.m.");
    // July is EDT (UTC-4): typed 13:00 stores 17:00Z.
    expect(parseTorontoWallTime("2026-07-16T13:00")?.toISOString()).toBe("2026-07-16T17:00:00.000Z");
    // Values that already carry an offset are absolute instants — unchanged.
    expect(parseTorontoWallTime("2026-12-16T13:00:00-05:00")?.toISOString()).toBe("2026-12-16T18:00:00.000Z");
    expect(parseTorontoWallTime("2026-12-16T13:00:00Z")?.toISOString()).toBe("2026-12-16T13:00:00.000Z");
    // Unparseable or impossible values return null.
    expect(parseTorontoWallTime("not a date")).toBeNull();
    expect(parseTorontoWallTime("2026-02-30T13:00")).toBeNull();
    expect(parseTorontoWallTime("")).toBeNull();
  });
});

describe("createAppointment — booking from a referral", () => {
  it("books a slot in a room, stores the room name, and writes an audit event", async () => {
    const { id } = await createAppointment(db, receptionCtx, {
      referralId: referralAId,
      specialistName: "Dr. R. Patel — Cardiology",
      scheduledAt: slot(16, 10, 30),
      durationMinutes: 30,
      locationId: room3Id,
    });
    const appt = await db.clinicAppointmentReference.findUnique({ where: { id } });
    expect(appt?.status).toBe("booked");
    expect(appt?.durationMinutes).toBe(30);
    expect(appt?.locationId).toBe(room3Id);
    expect(appt?.location).toBe("Exam Room 3");
    const audit = await db.auditEvent.findFirst({
      where: { organizationId: orgId, entityType: "ClinicAppointmentReference", entityId: id, action: "appointment.create" },
    });
    expect(audit).toBeTruthy();
    const detail = await getAppointmentDetail(db, adminCtx, id);
    expect(detail.patient.displayName).toBe("Margaret Ellis");
    expect(detail.referral.targetDate.toISOString()).toBe("2026-12-19T00:00:00.000Z");
    expect(detail.pastTarget).toBe(false);
  });

  it("flags a slot booked after the referral target date", async () => {
    const { id } = await createAppointment(db, adminCtx, {
      referralId: referralAId,
      specialistName: "Dr. R. Patel — Cardiology",
      scheduledAt: slot(20, 9, 0),
      durationMinutes: 30,
    });
    const detail = await getAppointmentDetail(db, adminCtx, id);
    expect(detail.pastTarget).toBe(true); // target is Dec 19; slot is Dec 20
  });

  it("stores a naive datetime-local value as Toronto wall time (D1 regression)", async () => {
    // The diary form sends bare "2026-12-18T13:00"; the action layer
    // parses it as Toronto wall time before booking (D1 fix). The
    // stored instant must be 18:00Z and the diary must show 1:00 p.m.,
    // not the 8:00 a.m. the old naive `new Date()` parse produced.
    const when = parseTorontoWallTime("2026-12-18T13:00");
    expect(when?.toISOString()).toBe("2026-12-18T18:00:00.000Z");
    const { id } = await createAppointment(db, receptionCtx, {
      referralId: referralBId,
      specialistName: "Dr. L. Nguyen — Orthopaedics",
      scheduledAt: when as Date,
      durationMinutes: 30,
    });
    const appt = await db.clinicAppointmentReference.findUnique({ where: { id } });
    expect(appt?.scheduledAt.toISOString()).toBe("2026-12-18T18:00:00.000Z");
    expect(appt ? formatSlotTime(appt.scheduledAt) : null).toBe("1:00 p.m.");
    expect(appt?.scheduledAt.toLocaleDateString("en-CA", { timeZone: "America/Toronto" })).toBe("2026-12-18");
  });

  it("refuses a past time, a bad duration, a non-room location, and a room from another clinic", async () => {
    await expect(
      createAppointment(db, adminCtx, { referralId: referralAId, specialistName: "Dr. X", scheduledAt: new Date("2026-12-01T10:00:00-05:00") }),
    ).rejects.toThrow(/already past/i);
    await expect(
      createAppointment(db, adminCtx, { referralId: referralAId, specialistName: "Dr. X", scheduledAt: slot(17, 9, 0), durationMinutes: 10 }),
    ).rejects.toThrow(/15 to 240 minutes/i);
    await expect(
      createAppointment(db, adminCtx, { referralId: referralAId, specialistName: "Dr. X", scheduledAt: slot(17, 9, 0), locationId: unit2bId }),
    ).rejects.toThrow(/not a room/i);
    await expect(
      createAppointment(db, adminCtx, { referralId: referralAId, specialistName: "Dr. X", scheduledAt: slot(17, 9, 0), locationId: clinic2RoomId }),
    ).rejects.toThrow(/different clinic/i);
  });

  it("refuses booking on a closed referral", async () => {
    const docId = await makeDoc(REFERRAL_TEXT, clinicId, nextRef());
    const { id } = await makeReferral(docId, { patientName: uniq("Closed Patient") });
    await cancelReferral(db, adminCtx, id, "Withdrawn by the sender");
    await expect(
      createAppointment(db, adminCtx, { referralId: id, specialistName: "Dr. R. Patel — Cardiology", scheduledAt: slot(17, 11, 0) }),
    ).rejects.toThrow(/closed/i);
  });

  it("refuses booking for roles without the follow-up gate, and across tenants", async () => {
    // LTC-only staff hold the roles but not the facility — refused by
    // facility scoping; a no-role user is refused by the permission gate.
    await expect(
      createAppointment(db, ltcOnlyCtx, { referralId: referralAId, specialistName: "Dr. X", scheduledAt: slot(17, 12, 0) }),
    ).rejects.toThrow(TenantAccessError);
    await expect(
      createAppointment(db, noRoleCtx, { referralId: referralAId, specialistName: "Dr. X", scheduledAt: slot(17, 12, 0) }),
    ).rejects.toThrow(PermissionDeniedError);
    await expect(
      createAppointment(db, otherOrgCtx, { referralId: referralAId, specialistName: "Dr. X", scheduledAt: slot(17, 12, 0) }),
    ).rejects.toThrow(TenantAccessError);
  });
});

describe("conflict detection — all three rules block", () => {
  it("blocks the same specialist overlapping, in plain words", async () => {
    await expect(
      createAppointment(db, adminCtx, {
        referralId: referralAId,
        specialistName: "dr. r. patel — cardiology", // case-insensitive match
        scheduledAt: slot(16, 10, 45),
        durationMinutes: 30,
      }),
    ).rejects.toThrow(/already has an appointment at/i);
    // Back-to-back is fine: the 10:30 slot ends at 11:00.
    const { id } = await createAppointment(db, adminCtx, {
      referralId: referralAId,
      specialistName: "Dr. R. Patel — Cardiology",
      scheduledAt: slot(16, 11, 0),
      durationMinutes: 30,
    });
    expect(id).toBeTruthy();
  });

  it("blocks the same room overlapping, but not a different room", async () => {
    await expect(
      createAppointment(db, adminCtx, {
        referralId: referralBId,
        specialistName: "Dr. L. Nguyen — Orthopaedics",
        scheduledAt: slot(16, 10, 45),
        durationMinutes: 30,
        locationId: room3Id,
      }),
    ).rejects.toThrow(/already booked/i);
    const { id } = await createAppointment(db, adminCtx, {
      referralId: referralBId,
      specialistName: "Dr. L. Nguyen — Orthopaedics",
      scheduledAt: slot(16, 10, 45),
      durationMinutes: 30,
      locationId: frontDeskId,
    });
    expect(id).toBeTruthy();
  });

  it("blocks the same patient double-booked at the same time", async () => {
    await expect(
      createAppointment(db, adminCtx, {
        referralId: referralAId,
        specialistName: "Dr. S. Wong — Dermatology",
        scheduledAt: slot(16, 10, 45),
        durationMinutes: 30,
      }),
    ).rejects.toThrow(/already has an appointment/i);
  });

  it("a cancelled appointment stops blocking", async () => {
    const { id } = await createAppointment(db, adminCtx, {
      referralId: referralBId,
      specialistName: "Dr. L. Nguyen — Orthopaedics",
      scheduledAt: slot(17, 9, 0),
      durationMinutes: 30,
      locationId: room3Id,
    });
    await setAppointmentStatus(db, managerCtx, id, "cancelled");
    const again = await createAppointment(db, adminCtx, {
      referralId: referralBId,
      specialistName: "Dr. L. Nguyen — Orthopaedics",
      scheduledAt: slot(17, 9, 0),
      durationMinutes: 30,
      locationId: room3Id,
    });
    expect(again.id).toBeTruthy();
  });

  it("findAppointmentConflicts classifies each rule separately", async () => {
    const conflicts = await findAppointmentConflicts(db, orgId, {
      specialistName: "Dr. R. Patel — Cardiology",
      scheduledAt: slot(16, 10, 45),
      durationMinutes: 30,
      locationId: room3Id,
      patientReferenceId: (await db.clinicReferral.findUnique({ where: { id: referralAId }, select: { patientReferenceId: true } }))!.patientReferenceId,
    });
    expect(conflicts.map((c) => c.kind).sort()).toEqual(["patient", "room", "specialist"]);
    expect(conflicts.every((c) => c.message.length > 0)).toBe(true);
  });

  it("the follow-up 'Appointment booked' path is blocked by the same rules", async () => {
    await expect(
      recordFollowUp(db, receptionCtx, referralAId, {
        type: "Appointment booked",
        note: "Trying to double-book.",
        appointment: { specialistName: "Dr. R. Patel — Cardiology", scheduledAt: slot(16, 10, 45) },
      }),
    ).rejects.toThrow(/already has an appointment/i);
  });
});

describe("updateAppointment — reschedule and room changes re-check", () => {
  it("moves a slot to free time, and refuses a move into a clash", async () => {
    const { id } = await createAppointment(db, adminCtx, {
      referralId: referralBId,
      specialistName: "Dr. L. Nguyen — Orthopaedics",
      scheduledAt: slot(18, 9, 0),
      durationMinutes: 30,
      locationId: frontDeskId,
    });
    await updateAppointment(db, receptionCtx, id, { scheduledAt: slot(18, 10, 0) });
    const moved = await db.clinicAppointmentReference.findUnique({ where: { id } });
    expect(moved?.scheduledAt.toISOString()).toBe("2026-12-18T15:00:00.000Z");
    // Into Dr. Patel's 10:30 Dec 16 slot — same room AND same time as the booked one.
    await expect(
      updateAppointment(db, adminCtx, id, { scheduledAt: slot(16, 10, 30), locationId: room3Id }),
    ).rejects.toThrow(/already taken/i);
    // Moving only the room onto a busy room is refused too.
    await expect(updateAppointment(db, adminCtx, id, { scheduledAt: slot(16, 10, 45), locationId: room3Id })).rejects.toThrow(
      /already booked/i,
    );
  });

  it("a cancelled appointment cannot be edited", async () => {
    const { id } = await createAppointment(db, adminCtx, {
      referralId: referralBId,
      specialistName: "Dr. L. Nguyen — Orthopaedics",
      scheduledAt: slot(18, 14, 0),
      durationMinutes: 30,
    });
    await setAppointmentStatus(db, managerCtx, id, "cancelled");
    await expect(updateAppointment(db, adminCtx, id, { scheduledAt: slot(18, 15, 0) })).rejects.toThrow(/only a booked appointment/i);
  });
});

describe("setAppointmentStatus — admin-recorded only", () => {
  it("allows booked → completed / cancelled / no-show and cancelled → booked; completed is terminal", async () => {
    const { id: doneId } = await createAppointment(db, adminCtx, {
      referralId: referralBId,
      specialistName: "Dr. L. Nguyen — Orthopaedics",
      scheduledAt: slot(19, 9, 0),
    });
    await setAppointmentStatus(db, managerCtx, doneId, "completed");
    expect((await db.clinicAppointmentReference.findUnique({ where: { id: doneId } }))?.status).toBe("completed");
    await expect(setAppointmentStatus(db, managerCtx, doneId, "booked")).rejects.toThrow(/cannot move/i);
    const { id: nsId } = await createAppointment(db, adminCtx, {
      referralId: referralBId,
      specialistName: "Dr. L. Nguyen — Orthopaedics",
      scheduledAt: slot(19, 10, 0),
    });
    await setAppointmentStatus(db, adminCtx, nsId, "no-show");
    expect((await db.clinicAppointmentReference.findUnique({ where: { id: nsId } }))?.status).toBe("no-show");
    await expect(setAppointmentStatus(db, adminCtx, nsId, "cancelled")).rejects.toThrow(/cannot move/i);
    const { id: reId } = await createAppointment(db, adminCtx, {
      referralId: referralBId,
      specialistName: "Dr. L. Nguyen — Orthopaedics",
      scheduledAt: slot(19, 11, 0),
    });
    await setAppointmentStatus(db, managerCtx, reId, "cancelled");
    await setAppointmentStatus(db, managerCtx, reId, "booked");
    expect((await db.clinicAppointmentReference.findUnique({ where: { id: reId } }))?.status).toBe("booked");
    const audit = await db.auditEvent.findFirst({
      where: { organizationId: orgId, entityType: "ClinicAppointmentReference", entityId: reId, action: "appointment.status" },
    });
    expect(audit).toBeTruthy();
  });

  it("reception cannot change a status", async () => {
    const { id } = await createAppointment(db, adminCtx, {
      referralId: referralBId,
      specialistName: "Dr. L. Nguyen — Orthopaedics",
      scheduledAt: slot(19, 13, 0),
    });
    await expect(setAppointmentStatus(db, receptionCtx, id, "completed")).rejects.toThrow(PermissionDeniedError);
    await expect(setAppointmentStatus(db, clinicianCtx, id, "cancelled")).rejects.toThrow(PermissionDeniedError);
  });
});

describe("diary lists — day / week / month, filters, isolation", () => {
  it("day returns only that day, week the week, month the month", async () => {
    const day = await listAppointments(db, adminCtx, { view: "day", date: "2026-12-16" });
    expect(day.rows.every((r) => r.scheduledAt.toISOString().startsWith("2026-12-16"))).toBe(true);
    expect(day.rows.length).toBeGreaterThan(0);
    expect(day.range.label).toContain("December 16");
    const week = await listAppointments(db, adminCtx, { view: "week", date: "2026-12-16" });
    expect(week.rows.length).toBeGreaterThanOrEqual(day.rows.length);
    expect(week.rows.every((r) => r.scheduledAt >= week.range.from && r.scheduledAt < week.range.to)).toBe(true);
    const month = await listAppointments(db, adminCtx, { view: "month", date: "2026-12-16" });
    expect(month.rows.length).toBeGreaterThanOrEqual(week.rows.length);
    expect(month.range.startDate).toBe("2026-12-01");
    const otherMonth = await listAppointments(db, adminCtx, { view: "month", date: "2027-01-05" });
    expect(otherMonth.rows.length).toBe(0);
  });

  it("filters by facility, specialist search, and status", async () => {
    // One booking in clinic 2 so the facility filter has something to find.
    const { id: c2Id } = await createAppointment(db, adminCtx, {
      referralId: referralC2Id,
      specialistName: "Dr. S. Wong — Dermatology",
      scheduledAt: slot(16, 14, 0),
      durationMinutes: 30,
      locationId: clinic2RoomId,
    });
    expect(c2Id).toBeTruthy();
    const c2 = await listAppointments(db, adminCtx, { view: "month", date: "2026-12-16", facilityId: clinic2Id });
    expect(c2.rows.length).toBe(1);
    expect(c2.rows.every((r) => r.facilityId === clinic2Id)).toBe(true);
    const q = await listAppointments(db, adminCtx, { view: "month", date: "2026-12-16", q: "nguyen" });
    expect(q.rows.length).toBeGreaterThan(0);
    expect(q.rows.every((r) => r.specialistName.toLowerCase().includes("nguyen"))).toBe(true);
    const booked = await listAppointments(db, adminCtx, { view: "month", date: "2026-12-16", status: "booked" });
    expect(booked.rows.every((r) => r.status === "booked")).toBe(true);
    const cancelled = await listAppointments(db, adminCtx, { view: "month", date: "2026-12-16", status: "cancelled" });
    expect(cancelled.rows.every((r) => r.status === "cancelled")).toBe(true);
    expect(cancelled.rows.length).toBeGreaterThan(0);
  });

  it("tenant isolation: another org and an LTC-only user see nothing; no-role sees nothing", async () => {
    const other = await listAppointments(db, otherOrgCtx, { view: "month", date: "2026-12-16" });
    expect(other.rows).toEqual([]);
    const ltcOnly = await listAppointments(db, ltcOnlyCtx, { view: "month", date: "2026-12-16" });
    expect(ltcOnly.rows).toEqual([]);
    const noRole = await listAppointments(db, noRoleCtx, { view: "month", date: "2026-12-16" });
    expect(noRole.rows).toEqual([]);
    await expect(getAppointmentDetail(db, otherOrgCtx, (await listAppointments(db, adminCtx, { view: "day", date: "2026-12-16" })).rows[0].id)).rejects.toThrow(
      TenantAccessError,
    );
  });
});

describe("rooms — Location is the room source", () => {
  it("lists only room / clinic-room kinds, facility-scoped", async () => {
    const adminRooms = await listRooms(db, adminCtx);
    expect(adminRooms.map((r) => r.name).sort()).toEqual(["Exam Room 1", "Exam Room 3", "Front Desk"]);
    expect(adminRooms.some((r) => r.name === "Unit 2B")).toBe(false);
    const managerRooms = await listRooms(db, managerCtx);
    expect(managerRooms.map((r) => r.name).sort()).toEqual(["Exam Room 3", "Front Desk"]);
    const c2Rooms = await listRooms(db, adminCtx, clinic2Id);
    expect(c2Rooms.map((r) => r.name)).toEqual(["Exam Room 1"]);
    expect(await listRooms(db, noRoleCtx)).toEqual([]);
  });

  it("day availability shows booked slots per room and free rooms as empty", async () => {
    const availability = await dayRoomAvailability(db, adminCtx, clinicId, "2026-12-16");
    const room3 = availability.find((r) => r.roomName === "Exam Room 3")!;
    expect(room3.slots.length).toBeGreaterThan(0);
    expect(room3.slots[0].specialistName).toContain("Patel");
    expect(room3.slots[0].patientName).toBe("Margaret Ellis");
    const free = await dayRoomAvailability(db, adminCtx, clinicId, "2026-12-25");
    expect(free.every((r) => r.slots.length === 0)).toBe(true);
  });
});

describe("appointment statuses", () => {
  it("covers the four statuses", () => {
    expect([...APPOINTMENT_STATUSES].sort()).toEqual(["booked", "cancelled", "completed", "no-show"]);
  });
});
