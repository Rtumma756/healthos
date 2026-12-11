// HealthOS booking diary — appointment service (Dec 10, 2026).
//
// The user reversed the Phase 3 record-only decision for appointments
// (PHASE3-CLINIC-SPEC.md §9 Q5 / QUALITY-BAR.md Phase 3 assumption 5:
// "record-only … No appointment diary, rooms, or conflict checking").
// The diary is an OPERATIONS-coordination tool: HealthOS is never the
// authoritative clinical record, and it never books into any EMR or
// scheduling system. It holds the clinic's own diary — day / week /
// month views over ClinicAppointmentReference rows, rooms from the
// existing Location model (kind room / clinic-room — no second room
// system), and server-side conflict checking that BLOCKS a double
// booking with a plain-words message.
//
// Conflict rules (all blocking, only `booked` appointments block):
//   - same specialist with overlapping times
//   - same room with overlapping times
//   - same patient reference double-booked at the same time
// Back-to-back slots (one ends exactly when the next starts) do NOT
// overlap. A cancelled / completed / no-show appointment never blocks.
//
// Permissions follow the referral follow-up gate: booking or changing
// a slot needs referrals.read + tasks.create at the facility (the same
// people who record an "Appointment booked" follow-up). Status changes
// (booked → completed / cancelled / no-show) are admin-recorded only —
// referrals.update (Facility Manager / Organization Admin) — per the
// status comment on ClinicAppointmentReference.
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTransactionRetry } from "../db";
import type { SessionContext } from "../auth";
import { hasPermission, PermissionDeniedError } from "../permissions";
import { facilityIdsFor, requireFacilityAccess, requireOrgAccess } from "../access";
import { writeAuditEvent } from "../audit";

type Db = PrismaClient | Prisma.TransactionClient;

export const APPOINTMENT_STATUSES = ["booked", "completed", "cancelled", "no-show"] as const;
export const APPOINTMENT_STATUS_LABELS: Record<string, string> = {
  booked: "Booked",
  completed: "Completed",
  cancelled: "Cancelled",
  "no-show": "No-show",
};
export const DEFAULT_DURATION_MINUTES = 30;
export const MIN_DURATION_MINUTES = 15;
export const MAX_DURATION_MINUTES = 240;

/** Room kinds on Location that a diary slot can sit in. */
export const ROOM_KINDS = ["room", "clinic-room"] as const;

// ---------- Pure time helpers (unit-tested, no DB) ----------

/** End of a slot: start + duration minutes. */
export function endOfAppointment(start: Date, durationMinutes: number): Date {
  return new Date(start.getTime() + durationMinutes * 60 * 1000);
}

/** Half-open overlap: [aStart, aEnd) intersects [bStart, bEnd). */
export function appointmentsOverlap(
  aStart: Date,
  aMinutes: number,
  bStart: Date,
  bMinutes: number,
): boolean {
  return aStart.getTime() < endOfAppointment(bStart, bMinutes).getTime() &&
    bStart.getTime() < endOfAppointment(aStart, aMinutes).getTime();
}

/** "2026-12-16" — the diary date param, a Toronto calendar day. */
export function parseDiaryDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** Today's Toronto calendar day as YYYY-MM-DD. */
export function todayToronto(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
}

function torontoOffsetMinutesAt(utcMs: number): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return (asUtc - utcMs) / 60000;
}

function torontoMidnightUtc(isoDate: string): Date {
  const [y, m, d] = isoDate.split("-").map(Number);
  const naive = Date.UTC(y, m - 1, d, 0, 0, 0);
  let guess = naive;
  for (let i = 0; i < 3; i++) guess = naive - torontoOffsetMinutesAt(guess) * 60000;
  return new Date(guess);
}

/**
 * Parse a `datetime-local` form value as Toronto wall time (D1 fix,
 * Dec 10, 2026). A bare value ("2026-12-16T13:00") has no offset, so
 * `new Date(value)` would read it as UTC on a UTC server and land the
 * booking 4–5 hours early; here it is read as 13:00 in America/Toronto
 * (18:00Z in December, 17:00Z in July). Values that already carry an
 * offset ("…T13:00:00-05:00" or "…Z") are absolute instants and parse
 * as-is, so existing callers/tests passing explicit offsets are
 * unchanged. Returns null for anything unparseable (including
 * impossible calendar dates like Feb 30).
 */
export function parseTorontoWallTime(value: string): Date | null {
  const raw = value.trim();
  if (!raw) return null;
  if (/([zZ]|[+-]\d{2}:?\d{2})$/.test(raw)) {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const s = Number(m[6] ?? 0);
  const naive = Date.UTC(y, mo - 1, d, h, mi, s);
  const check = new Date(naive);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== mo - 1 ||
    check.getUTCDate() !== d ||
    check.getUTCHours() !== h ||
    check.getUTCMinutes() !== mi ||
    check.getUTCSeconds() !== s
  ) {
    return null;
  }
  let guess = naive;
  for (let i = 0; i < 3; i++) guess = naive - torontoOffsetMinutesAt(guess) * 60000;
  return new Date(guess);
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + days));
  return next.toISOString().slice(0, 10);
}

/** UTC instants bounding one Toronto calendar day. */
export function torontoDayBounds(isoDate: string): { from: Date; to: Date } {
  return { from: torontoMidnightUtc(isoDate), to: torontoMidnightUtc(addDaysIso(isoDate, 1)) };
}

export type DiaryView = "day" | "week" | "month";

export interface DiaryRange {
  view: DiaryView;
  /** First day shown, Toronto calendar date. */
  startDate: string;
  /** Last day shown, Toronto calendar date. */
  endDate: string;
  from: Date;
  to: Date;
  label: string;
}

/** The date range a diary view covers (weeks start Sunday, en-CA). */
export function diaryRange(view: DiaryView, isoDate: string): DiaryRange {
  if (view === "week") {
    const [y, m, d] = isoDate.split("-").map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
    const start = addDaysIso(isoDate, -dow);
    const end = addDaysIso(start, 6);
    const fmt = (s: string) => {
      const [yy, mm, dd] = s.split("-").map(Number);
      return new Date(Date.UTC(yy, mm - 1, dd)).toLocaleDateString("en-CA", { timeZone: "UTC", month: "short", day: "numeric" });
    };
    return { view, startDate: start, endDate: end, from: torontoMidnightUtc(start), to: torontoMidnightUtc(addDaysIso(end, 1)), label: `${fmt(start)} – ${fmt(end)}` };
  }
  if (view === "month") {
    const start = isoDate.slice(0, 7) + "-01";
    const [y, m] = isoDate.split("-").map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const last = `${isoDate.slice(0, 7)}-${String(lastDay).padStart(2, "0")}`;
    const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-CA", { timeZone: "UTC", month: "long", year: "numeric" });
    return { view, startDate: start, endDate: last, from: torontoMidnightUtc(start), to: torontoMidnightUtc(addDaysIso(last, 1)), label };
  }
  const label = new Date(isoDate + "T00:00:00Z").toLocaleDateString("en-CA", {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  const { from, to } = torontoDayBounds(isoDate);
  return { view, startDate: isoDate, endDate: isoDate, from, to, label };
}

/** "10:30 a.m." for a slot start, Toronto time. */
export function formatSlotTime(value: Date): string {
  return value.toLocaleTimeString("en-CA", { timeZone: "America/Toronto", hour: "numeric", minute: "2-digit" });
}

// ---------- Access helpers ----------

function needBook(ctx: SessionContext): void {
  if (!hasPermission(ctx.user.roles, "referrals", "read") || !hasPermission(ctx.user.roles, "tasks", "create")) {
    throw new PermissionDeniedError(
      "appointment.book",
      "Booking an appointment needs referrals.read and tasks.create — Reception, Clinician, Care Staff, Facility Manager and Organization Admin can do this.",
    );
  }
}

function needStatus(ctx: SessionContext): void {
  if (!hasPermission(ctx.user.roles, "referrals", "update")) {
    throw new PermissionDeniedError(
      "referrals.update",
      "Only a Facility Manager or Organization Admin can change an appointment's status.",
    );
  }
}

async function loadReferralForBooking(
  db: Db,
  ctx: SessionContext,
  referralId: string,
) {
  const referral = await db.clinicReferral.findUnique({
    where: { id: referralId },
    include: { patientReference: true, facility: true },
  });
  if (!referral) throw new Error("Referral not found.");
  requireOrgAccess(ctx, referral.organizationId);
  if (!ctx.user.roles.includes("Organization Admin")) {
    const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
    requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), referral.facilityId);
  }
  return referral;
}

async function loadAppointment(
  db: Db,
  ctx: SessionContext,
  appointmentId: string,
) {
  const appointment = await db.clinicAppointmentReference.findUnique({
    where: { id: appointmentId },
    include: { referral: { include: { patientReference: true, facility: true } }, locationRef: true },
  });
  if (!appointment) throw new Error("Appointment not found.");
  requireOrgAccess(ctx, appointment.organizationId);
  if (!ctx.user.roles.includes("Organization Admin")) {
    const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
    requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), appointment.referral.facilityId);
  }
  return appointment;
}

function normaliseSpecialist(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

function validateDuration(value: number | undefined): number {
  const minutes = value ?? DEFAULT_DURATION_MINUTES;
  if (!Number.isInteger(minutes) || minutes < MIN_DURATION_MINUTES || minutes > MAX_DURATION_MINUTES) {
    throw new Error(`An appointment lasts ${MIN_DURATION_MINUTES} to ${MAX_DURATION_MINUTES} minutes — ${minutes} is outside that range.`);
  }
  return minutes;
}

async function validateRoom(
  db: Db,
  organizationId: string,
  facilityId: string,
  locationId: string | null | undefined,
) {
  if (!locationId) return null;
  const room = await db.location.findUnique({ where: { id: locationId } });
  if (!room || room.organizationId !== organizationId) throw new Error("That room does not exist in this organisation.");
  if (room.facilityId !== facilityId) throw new Error("That room belongs to a different clinic — pick a room in this referral's clinic.");
  if (!ROOM_KINDS.includes(room.kind as (typeof ROOM_KINDS)[number])) {
    throw new Error(`"${room.name}" is a ${room.kind}, not a room — pick a room or clinic room.`);
  }
  return room;
}

// ---------- Conflict checking (the core of the diary) ----------

export interface AppointmentSlot {
  specialistName: string;
  scheduledAt: Date;
  durationMinutes?: number;
  locationId?: string | null;
  /** Patient reference id — for the patient double-booking rule. */
  patientReferenceId?: string | null;
}

export interface AppointmentConflict {
  kind: "specialist" | "room" | "patient";
  /** Plain-words message naming the clash. */
  message: string;
  appointmentId: string;
  scheduledAt: Date;
  specialistName: string;
}

/**
 * Every booked appointment that overlaps the proposed slot, classified
 * by which rule it breaks. Only `booked` appointments block; a
 * cancelled, completed or no-show slot never blocks. Pure overlap math
 * is in appointmentsOverlap; the DB query narrows to candidates whose
 * start falls before the proposed end, and the exact overlap is
 * checked here (Prisma cannot filter on start + duration).
 */
export async function findAppointmentConflicts(
  db: Db,
  organizationId: string,
  slot: AppointmentSlot,
  excludeId?: string,
): Promise<AppointmentConflict[]> {
  const minutes = validateDuration(slot.durationMinutes);
  const end = endOfAppointment(slot.scheduledAt, minutes);
  const candidates = await db.clinicAppointmentReference.findMany({
    where: {
      organizationId,
      status: "booked",
      ...(excludeId ? { id: { not: excludeId } } : {}),
      scheduledAt: { lt: end },
    },
    include: {
      referral: { select: { patientReferenceId: true } },
      locationRef: { select: { name: true } },
    },
    orderBy: { scheduledAt: "asc" },
  });
  const overlapping = candidates.filter((c) => appointmentsOverlap(slot.scheduledAt, minutes, c.scheduledAt, c.durationMinutes));
  const conflicts: AppointmentConflict[] = [];
  const specialist = normaliseSpecialist(slot.specialistName);
  for (const c of overlapping) {
    const when = formatSlotTime(c.scheduledAt);
    if (specialist && normaliseSpecialist(c.specialistName) === specialist) {
      conflicts.push({
        kind: "specialist",
        message: `${c.specialistName} already has an appointment at ${when} — pick another time.`,
        appointmentId: c.id,
        scheduledAt: c.scheduledAt,
        specialistName: c.specialistName,
      });
    }
    if (slot.locationId && c.locationId && c.locationId === slot.locationId) {
      conflicts.push({
        kind: "room",
        message: `${c.locationRef?.name ?? "That room"} is already booked at ${when} — pick another room or time.`,
        appointmentId: c.id,
        scheduledAt: c.scheduledAt,
        specialistName: c.specialistName,
      });
    }
    if (slot.patientReferenceId && c.referral.patientReferenceId === slot.patientReferenceId) {
      conflicts.push({
        kind: "patient",
        message: `This patient already has an appointment at ${when} — one booking at a time.`,
        appointmentId: c.id,
        scheduledAt: c.scheduledAt,
        specialistName: c.specialistName,
      });
    }
  }
  // One conflict per rule (the first clash found is the one named).
  const seen = new Set<string>();
  return conflicts.filter((c) => (seen.has(c.kind) ? false : (seen.add(c.kind), true)));
}

/** Blocking check — throws a plain-words error naming every clash. */
export async function assertNoConflicts(
  db: Db,
  organizationId: string,
  slot: AppointmentSlot,
  excludeId?: string,
): Promise<void> {
  const conflicts = await findAppointmentConflicts(db, organizationId, slot, excludeId);
  if (conflicts.length > 0) {
    throw new Error(
      `That slot is already taken — ${conflicts.map((c) => c.message).join(" ")}`,
    );
  }
}

// ---------- Create / update / status ----------

export interface CreateAppointmentInput {
  referralId: string;
  specialistName: string;
  scheduledAt: Date;
  durationMinutes?: number;
  locationId?: string | null;
  location?: string | null;
}

export async function createAppointment(
  db: PrismaClient,
  ctx: SessionContext,
  input: CreateAppointmentInput,
  now: Date = new Date(),
): Promise<{ id: string }> {
  needBook(ctx);
  const referral = await loadReferralForBooking(db, ctx, input.referralId);
  if (referral.status !== "open") throw new Error("This referral is closed — reopen it before booking an appointment.");
  const specialistName = input.specialistName.trim();
  if (!specialistName) throw new Error("Say which specialist the appointment is with.");
  if (!input.scheduledAt || Number.isNaN(input.scheduledAt.getTime())) {
    throw new Error("Pick a date and time for the appointment.");
  }
  if (input.scheduledAt.getTime() < now.getTime()) {
    throw new Error("That time is already past — pick a future time.");
  }
  const durationMinutes = validateDuration(input.durationMinutes);
  const room = await validateRoom(db, referral.organizationId, referral.facilityId, input.locationId);
  await assertNoConflicts(db, referral.organizationId, {
    specialistName,
    scheduledAt: input.scheduledAt,
    durationMinutes,
    locationId: input.locationId ?? null,
    patientReferenceId: referral.patientReferenceId,
  });
  const created = await withTransactionRetry(db, async (tx) => {
    const appt = await tx.clinicAppointmentReference.create({
      data: {
        organizationId: referral.organizationId,
        referralId: referral.id,
        specialistName,
        scheduledAt: input.scheduledAt,
        durationMinutes,
        locationId: room?.id ?? null,
        location: room ? room.name : input.location?.trim() || null,
        status: "booked",
        createdById: ctx.user.id,
      },
    });
    await writeAuditEvent(tx, {
      organizationId: referral.organizationId,
      facilityId: referral.facilityId,
      actorId: ctx.user.id,
      action: "appointment.create",
      entityType: "ClinicAppointmentReference",
      entityId: appt.id,
      after: {
        referralId: referral.id,
        referenceNo: referral.referenceNo,
        specialistName,
        scheduledAt: input.scheduledAt.toISOString(),
        durationMinutes,
        locationId: room?.id ?? null,
      },
    });
    return appt;
  });
  return { id: created.id };
}

export interface UpdateAppointmentInput {
  specialistName?: string;
  scheduledAt?: Date;
  durationMinutes?: number;
  locationId?: string | null;
  location?: string | null;
}

export async function updateAppointment(
  db: PrismaClient,
  ctx: SessionContext,
  appointmentId: string,
  input: UpdateAppointmentInput,
  now: Date = new Date(),
): Promise<void> {
  needBook(ctx);
  const appointment = await loadAppointment(db, ctx, appointmentId);
  if (appointment.status !== "booked") {
    throw new Error("Only a booked appointment can be changed — a completed, cancelled or no-show appointment stays as it is.");
  }
  const specialistName = (input.specialistName ?? appointment.specialistName).trim();
  if (!specialistName) throw new Error("Say which specialist the appointment is with.");
  const scheduledAt = input.scheduledAt ?? appointment.scheduledAt;
  if (Number.isNaN(scheduledAt.getTime())) throw new Error("Pick a date and time for the appointment.");
  if (scheduledAt.getTime() < now.getTime()) throw new Error("That time is already past — pick a future time.");
  const durationMinutes = validateDuration(input.durationMinutes ?? appointment.durationMinutes);
  const locationId = input.locationId !== undefined ? input.locationId : appointment.locationId;
  const room = await validateRoom(db, appointment.organizationId, appointment.referral.facilityId, locationId);
  await assertNoConflicts(
    db,
    appointment.organizationId,
    {
      specialistName,
      scheduledAt,
      durationMinutes,
      locationId: locationId ?? null,
      patientReferenceId: appointment.referral.patientReferenceId,
    },
    appointment.id,
  );
  const patch: Prisma.ClinicAppointmentReferenceUpdateInput = {
    specialistName,
    scheduledAt,
    durationMinutes,
    // The room is a relation (locationRef) — the checked update input
    // takes connect/disconnect, not the raw locationId scalar.
    locationRef: room ? { connect: { id: room.id } } : { disconnect: true },
    location: room ? room.name : (input.location !== undefined ? input.location?.trim() || null : appointment.location),
  };
  const before = {
    specialistName: appointment.specialistName,
    scheduledAt: appointment.scheduledAt.toISOString(),
    durationMinutes: appointment.durationMinutes,
    locationId: appointment.locationId,
    location: appointment.location,
  };
  await withTransactionRetry(db, async (tx) => {
    await tx.clinicAppointmentReference.update({ where: { id: appointmentId }, data: patch });
    await writeAuditEvent(tx, {
      organizationId: appointment.organizationId,
      facilityId: appointment.referral.facilityId,
      actorId: ctx.user.id,
      action: "appointment.update",
      entityType: "ClinicAppointmentReference",
      entityId: appointmentId,
      before: before as unknown as Prisma.InputJsonValue,
      after: {
        specialistName,
        scheduledAt: scheduledAt.toISOString(),
        durationMinutes,
        locationId: room?.id ?? null,
        location: patch.location as string | null,
      } as unknown as Prisma.InputJsonValue,
    });
  });
}

/**
 * Status transitions — admin-recorded only (Manager/Admin).
 * booked → completed | cancelled | no-show; cancelled → booked
 * (re-book). Completed and no-show are terminal.
 */
export async function setAppointmentStatus(
  db: PrismaClient,
  ctx: SessionContext,
  appointmentId: string,
  status: string,
): Promise<void> {
  needStatus(ctx);
  if (!APPOINTMENT_STATUSES.includes(status as (typeof APPOINTMENT_STATUSES)[number])) {
    throw new Error("Choose a status from the list: booked, completed, cancelled or no-show.");
  }
  const appointment = await loadAppointment(db, ctx, appointmentId);
  const from = appointment.status;
  const allowed: Record<string, string[]> = {
    booked: ["completed", "cancelled", "no-show"],
    cancelled: ["booked"],
    completed: [],
    "no-show": [],
  };
  if (!(allowed[from] ?? []).includes(status)) {
    throw new Error(
      from === status
        ? `This appointment is already ${APPOINTMENT_STATUS_LABELS[from]?.toLowerCase() ?? from}.`
        : `A ${APPOINTMENT_STATUS_LABELS[from]?.toLowerCase() ?? from} appointment cannot move to ${APPOINTMENT_STATUS_LABELS[status]?.toLowerCase() ?? status}.`,
    );
  }
  await withTransactionRetry(db, async (tx) => {
    await tx.clinicAppointmentReference.update({ where: { id: appointmentId }, data: { status } });
    await writeAuditEvent(tx, {
      organizationId: appointment.organizationId,
      facilityId: appointment.referral.facilityId,
      actorId: ctx.user.id,
      action: "appointment.status",
      entityType: "ClinicAppointmentReference",
      entityId: appointmentId,
      before: { status: from },
      after: { status },
    });
  });
}

// ---------- Read (diary list + detail + rooms) ----------

export interface DiaryAppointmentRow {
  id: string;
  specialistName: string;
  scheduledAt: Date;
  durationMinutes: number;
  endsAt: Date;
  location: string | null;
  roomName: string | null;
  status: string;
  referralId: string;
  referenceNo: string;
  patientName: string;
  patientAgeYears: number | null;
  facilityId: string;
  facilityName: string;
  targetDate: Date;
  /** True when the slot sits after the referral's target date. */
  pastTarget: boolean;
  createdByName: string | null;
}

export interface DiaryFilters {
  view?: DiaryView;
  date?: string; // Toronto calendar day, YYYY-MM-DD
  facilityId?: string;
  q?: string; // specialist / patient / reference
  status?: string; // all | booked | completed | cancelled | no-show
}

/** Facility-scoped diary list over one view's range. No-role users see nothing. */
export async function listAppointments(
  db: PrismaClient,
  ctx: SessionContext,
  filters: DiaryFilters = {},
  now: Date = new Date(),
): Promise<{ rows: DiaryAppointmentRow[]; range: DiaryRange }> {
  const view: DiaryView = filters.view === "week" || filters.view === "month" ? filters.view : "day";
  const date = parseDiaryDate(filters.date) ?? todayToronto(now);
  const range = diaryRange(view, date);
  if (!hasPermission(ctx.user.roles, "referrals", "read")) return { rows: [], range };
  const allowed = await facilityIdsFor(db, ctx);
  const status = APPOINTMENT_STATUSES.includes(filters.status as (typeof APPOINTMENT_STATUSES)[number])
    ? filters.status!
    : "";
  const q = (filters.q ?? "").trim().toLowerCase();
  const appointments = await db.clinicAppointmentReference.findMany({
    where: {
      organizationId: ctx.user.organizationId,
      scheduledAt: { gte: range.from, lt: range.to },
      ...(status ? { status } : {}),
      ...(filters.facilityId && allowed.includes(filters.facilityId)
        ? { referral: { facilityId: filters.facilityId } }
        : { referral: { facilityId: { in: allowed } } }),
    },
    orderBy: { scheduledAt: "asc" },
    include: {
      referral: { include: { patientReference: true, facility: true } },
      locationRef: { select: { name: true } },
      createdBy: { select: { name: true } },
    },
  });
  const rows: DiaryAppointmentRow[] = appointments.map((a) => ({
    id: a.id,
    specialistName: a.specialistName,
    scheduledAt: a.scheduledAt,
    durationMinutes: a.durationMinutes,
    endsAt: endOfAppointment(a.scheduledAt, a.durationMinutes),
    location: a.location,
    roomName: a.locationRef?.name ?? null,
    status: a.status,
    referralId: a.referralId,
    referenceNo: a.referral.referenceNo,
    patientName: a.referral.patientReference.displayName,
    patientAgeYears: a.referral.patientReference.ageYears,
    facilityId: a.referral.facilityId,
    facilityName: a.referral.facility?.name ?? "—",
    targetDate: a.referral.targetDate,
    pastTarget: a.scheduledAt.getTime() > a.referral.targetDate.getTime() + 24 * 60 * 60 * 1000,
    createdByName: a.createdBy?.name ?? null,
  }));
  return {
    rows: rows.filter((r) =>
      q ? `${r.patientName} ${r.referenceNo} ${r.specialistName} ${r.roomName ?? ""} ${r.location ?? ""}`.toLowerCase().includes(q) : true,
    ),
    range,
  };
}

export async function getAppointmentDetail(db: PrismaClient, ctx: SessionContext, appointmentId: string) {
  if (!hasPermission(ctx.user.roles, "referrals", "read")) {
    throw new PermissionDeniedError("referrals.read", "Your role does not allow reading referrals.");
  }
  const a = await loadAppointment(db, ctx, appointmentId);
  return {
    id: a.id,
    specialistName: a.specialistName,
    scheduledAt: a.scheduledAt,
    durationMinutes: a.durationMinutes,
    endsAt: endOfAppointment(a.scheduledAt, a.durationMinutes),
    location: a.location,
    room: a.locationRef,
    status: a.status,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    referral: a.referral,
    patient: a.referral.patientReference,
    facilityName: a.referral.facility?.name ?? "—",
    pastTarget: a.scheduledAt.getTime() > a.referral.targetDate.getTime() + 24 * 60 * 60 * 1000,
    canBook:
      hasPermission(ctx.user.roles, "referrals", "read") && hasPermission(ctx.user.roles, "tasks", "create"),
    canManageStatus: hasPermission(ctx.user.roles, "referrals", "update"),
  };
}

/** Rooms a diary slot can sit in — Location rows of kind room / clinic-room, facility-scoped. */
export async function listRooms(
  db: PrismaClient,
  ctx: SessionContext,
  facilityId?: string,
): Promise<{ id: string; name: string; kind: string; facilityId: string; facilityName: string }[]> {
  if (!hasPermission(ctx.user.roles, "referrals", "read")) return [];
  const allowed = await facilityIdsFor(db, ctx);
  const rooms = await db.location.findMany({
    where: {
      organizationId: ctx.user.organizationId,
      kind: { in: [...ROOM_KINDS] },
      facilityId: facilityId && allowed.includes(facilityId) ? facilityId : { in: allowed },
    },
    orderBy: [{ facilityId: "asc" }, { name: "asc" }],
    include: { facility: { select: { name: true } } },
  });
  return rooms.map((r) => ({ id: r.id, name: r.name, kind: r.kind, facilityId: r.facilityId, facilityName: r.facility?.name ?? "—" }));
}

export interface RoomDaySlot {
  appointmentId: string;
  from: Date;
  to: Date;
  specialistName: string;
  patientName: string;
}

export interface RoomAvailability {
  roomId: string;
  roomName: string;
  facilityName: string;
  slots: RoomDaySlot[];
}

/**
 * Room availability for one Toronto day: every room in the facility
 * with the booked slots sitting in it that day. A room with no slots
 * is free all day.
 */
export async function dayRoomAvailability(
  db: PrismaClient,
  ctx: SessionContext,
  facilityId: string,
  isoDate: string,
): Promise<RoomAvailability[]> {
  const rooms = await listRooms(db, ctx, facilityId);
  const { from, to } = torontoDayBounds(isoDate);
  const booked = await db.clinicAppointmentReference.findMany({
    where: {
      organizationId: ctx.user.organizationId,
      status: "booked",
      locationId: { in: rooms.map((r) => r.id) },
      scheduledAt: { gte: from, lt: to },
    },
    orderBy: { scheduledAt: "asc" },
    include: { referral: { include: { patientReference: true } } },
  });
  const byRoom = new Map<string, RoomDaySlot[]>();
  for (const b of booked) {
    if (!b.locationId) continue;
    const list = byRoom.get(b.locationId) ?? [];
    list.push({
      appointmentId: b.id,
      from: b.scheduledAt,
      to: endOfAppointment(b.scheduledAt, b.durationMinutes),
      specialistName: b.specialistName,
      patientName: b.referral.patientReference.displayName,
    });
    byRoom.set(b.locationId, list);
  }
  return rooms.map((r) => ({ roomId: r.id, roomName: r.name, facilityName: r.facilityName, slots: byRoom.get(r.id) ?? [] }));
}
