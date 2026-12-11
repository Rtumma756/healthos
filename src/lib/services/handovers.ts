// HealthOS LTC shift-handover service — Phase 4.
// A LtcShiftHandover is the locked, attributed record of a shift
// change at one home: compiled from live data, acknowledged item by
// item by the incoming shift, signed by both sides, then immutable.
// Corrections after signing are recorded as a NEW observation linked
// to the handover + audit `handover.correction` — never a mutation
// of the signed record (enforced server-side AND by a database
// trigger in the Phase 4 migration).
//
// Lifecycle (spec PHASE4-LTC-SPEC.md §2.4):
//   draft -> compiled -> signed.
//   compile   — Manager/Admin only; snapshots the 5 fixed items into
//               LtcHandoverItem rows from live data. Re-compiling
//               before signing replaces the draft items (audited).
//   acknowledge — any incoming-shift user with facility access;
//               one LtcHandoverAcknowledgement row per (handover,
//               item) with who + Toronto time. Different items may
//               be acknowledged by different incoming staff.
//   sign-outgoing — the compiler (Manager/Admin).
//   sign-incoming — any incoming-shift user with facility access,
//               only once ALL 5 items are acknowledged AND the
//               outgoing signature exists. Both signatures lock the
//               handover: status `signed`, immutable.
//
// Shifts (spec §2.4 proposed default): 7:00 a.m.–7:00 p.m. /
// 7:00 p.m.–7:00 a.m. Toronto time. Whether shift times are
// configurable per facility is an open question (§11.3) — the
// defaults below are the spec's, recorded as an assumption.
// A handover is per facility (spec §11.8 default), not per unit.
//
// Handover is NOT a workflow instance — its own lifecycle, its own
// audit events (spec §2.6).
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTransactionRetry } from "../db";
import type { SessionContext } from "../auth";
import { hasPermission, PermissionDeniedError } from "../permissions";
import { facilityIdsFor, requireFacilityAccess, requireOrgAccess } from "../access";
import { writeAuditEvent } from "../audit";
import { createNotification, managerUserIds } from "./notifications";
import { listAssigneesForFacility } from "./assignees";
import { observationReviewState, utcMidnight, addDays } from "./observations";

type Db = PrismaClient | Prisma.TransactionClient;

/** The 5 fixed acknowledgement items (design pack screen 05). */
export const HANDOVER_ITEMS = [
  { key: "escalations", title: "I read the escalations" },
  { key: "attention", title: "I read the residents needing attention" },
  { key: "carried-tasks", title: "I accept the carried-over tasks" },
  { key: "contacts", title: "I know who to call" },
  { key: "med-round", title: "I checked the medication-round list" },
] as const;

export const HANDOVER_ITEM_KEYS = HANDOVER_ITEMS.map((i) => i.key);
export const HANDOVER_STATUSES = ["draft", "compiled", "signed"] as const;

// ---------- Pure helpers (unit-tested, no DB) ----------

/** Toronto wall-clock offset from UTC at an instant, in ms (Toronto minus UTC). */
export function torontoOffsetMs(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Toronto",
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const wallAsUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return wallAsUtc - at.getTime();
}

/** A Toronto wall time (year/month/day/hour/minute) as a UTC instant. */
export function torontoWallToUtc(year: number, month: number, day: number, hour: number, minute = 0): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  // One correction pass is exact: the offset is constant across the
  // few hours between the guess and the true instant except across a
  // DST transition, where the second pass below settles it.
  let corrected = new Date(guess - torontoOffsetMs(new Date(guess)));
  corrected = new Date(guess - torontoOffsetMs(corrected));
  return corrected;
}

/** Shift window for an outgoing shift: [windowStart, boundaryAt). */
export function shiftWindow(shiftDate: Date, outgoingShift: string): { start: Date; boundaryAt: Date } {
  const y = shiftDate.getUTCFullYear();
  const m = shiftDate.getUTCMonth() + 1;
  const d = shiftDate.getUTCDate();
  if (outgoingShift === "night") {
    // Night shift worked 7:00 p.m. on shiftDate -> 7:00 a.m. next day.
    return { start: torontoWallToUtc(y, m, d, 19), boundaryAt: torontoWallToUtc(y, m, d + 1, 7) };
  }
  // Day shift worked 7:00 a.m. -> 7:00 p.m. on shiftDate.
  return { start: torontoWallToUtc(y, m, d, 7), boundaryAt: torontoWallToUtc(y, m, d, 19) };
}

export interface ShiftBoundary {
  facilityId: string;
  shiftDate: Date; // UTC midnight of the outgoing shift's date
  outgoingShift: string; // day | night
  incomingShift: string; // night | day
  boundaryAt: Date;
}

/**
 * The shift boundaries for the last `days` days at one facility:
 * two per day (day -> night at 7:00 p.m., night -> day at 7:00 a.m.
 * the next morning). "Today" is the Toronto calendar day of `now`.
 */
/** Toronto calendar day of `now`, as UTC midnight of that day. */
export function torontoTodayUtcMidnight(now: Date): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return new Date(Date.UTC(get("year"), get("month") - 1, get("day")));
}

export function shiftBoundariesForFacility(facilityId: string, days: number, now: Date = new Date()): ShiftBoundary[] {
  const out: ShiftBoundary[] = [];
  const today = torontoTodayUtcMidnight(now);
  for (let i = days - 1; i >= 0; i--) {
    const date = addDays(today, -i);
    for (const outgoingShift of ["day", "night"] as const) {
      const { boundaryAt } = shiftWindow(date, outgoingShift);
      if (boundaryAt.getTime() > now.getTime()) continue; // boundary still ahead
      out.push({
        facilityId,
        shiftDate: date,
        outgoingShift,
        incomingShift: outgoingShift === "day" ? "night" : "day",
        boundaryAt,
      });
    }
  }
  return out;
}

/** Boundaries for the last `days` days across the caller's facilities. */
export async function shiftBoundaries(
  db: PrismaClient,
  ctx: SessionContext,
  days: number,
  now: Date = new Date(),
): Promise<ShiftBoundary[]> {
  const allowed = await facilityIdsFor(db, ctx);
  const out: ShiftBoundary[] = [];
  for (const facilityId of allowed) out.push(...shiftBoundariesForFacility(facilityId, days, now));
  return out;
}

// ---------- Access helpers ----------

function needCompile(ctx: SessionContext): void {
  if (!hasPermission(ctx.user.roles, "handovers", "create")) {
    throw new PermissionDeniedError(
      "handovers.create",
      "Only a Facility Manager or Organization Admin can compile a handover.",
    );
  }
}

function needAcknowledge(ctx: SessionContext): void {
  if (!hasPermission(ctx.user.roles, "handovers", "approve")) {
    throw new PermissionDeniedError(
      "handovers.approve",
      "Only Care Staff, a Clinician, a Facility Manager or an Organization Admin can acknowledge a handover.",
    );
  }
}

function needOutgoingSign(ctx: SessionContext): void {
  // Outgoing sign is the compiler (Manager/Admin) or the outgoing
  // shift lead — handovers.create is held by Manager/Admin only.
  if (!hasPermission(ctx.user.roles, "handovers", "create")) {
    throw new PermissionDeniedError(
      "handovers.sign-outgoing",
      "Only a Facility Manager or Organization Admin can sign as the outgoing shift.",
    );
  }
}

async function checkHandoverAccess(
  db: Db,
  ctx: SessionContext,
  handover: { organizationId: string; facilityId: string },
): Promise<void> {
  requireOrgAccess(ctx, handover.organizationId);
  if (ctx.user.roles.includes("Organization Admin")) return;
  const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
  requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), handover.facilityId);
}

async function loadHandover(db: Db, ctx: SessionContext, handoverId: string) {
  const handover = await db.ltcShiftHandover.findUnique({
    where: { id: handoverId },
    include: {
      facility: true,
      items: { orderBy: { sortOrder: "asc" } },
      acknowledgements: { include: { acknowledgedBy: { select: { id: true, name: true } } } },
      compiledBy: { select: { id: true, name: true } },
      outgoingSignedBy: { select: { id: true, name: true } },
      incomingSignedBy: { select: { id: true, name: true } },
    },
  });
  if (!handover) throw new Error("Handover not found.");
  await checkHandoverAccess(db, ctx, handover);
  return handover;
}

// ---------- Compile ----------

export interface CompileHandoverInput {
  facilityId: string;
  shiftDate: Date; // UTC midnight of the outgoing shift's date
  outgoingShift: string; // day | night
  supervisorNote?: string;
}

/**
 * Compile (or re-compile, before signing) a handover from live data.
 * Snapshots the 5 fixed items into LtcHandoverItem rows. A signed
 * handover refuses re-compilation (server-side; the DB trigger
 * rejects it too).
 */
export async function compileHandover(
  db: PrismaClient,
  ctx: SessionContext,
  input: CompileHandoverInput,
): Promise<{ id: string; status: string }> {
  needCompile(ctx);
  const facility = await db.facility.findUnique({ where: { id: input.facilityId } });
  if (!facility) throw new Error("Facility not found.");
  requireOrgAccess(ctx, facility.organizationId);
  if (!ctx.user.roles.includes("Organization Admin")) {
    const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
    requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), facility.id);
  }
  if (facility.kind !== "ltc") throw new Error("A handover belongs to a long-term care home — this facility is not one.");
  if (input.outgoingShift !== "day" && input.outgoingShift !== "night") {
    throw new Error("Choose the outgoing shift: day or night.");
  }
  const shiftDate = utcMidnight(input.shiftDate);
  const incomingShift = input.outgoingShift === "day" ? "night" : "day";
  const { start, boundaryAt } = shiftWindow(shiftDate, input.outgoingShift);
  const now = new Date();

  const compiled = await withTransactionRetry(db, async (tx) => {
    const existing = await tx.ltcShiftHandover.findUnique({
      where: {
        organizationId_facilityId_shiftDate_outgoingShift: {
          organizationId: facility.organizationId,
          facilityId: facility.id,
          shiftDate,
          outgoingShift: input.outgoingShift,
        },
      },
    });
    if (existing?.status === "signed") {
      throw new Error("This handover is signed — it cannot be re-compiled. Record a correction as a new observation instead.");
    }
    const isRecompile = !!existing;

    // --- Live data for the snapshot ---
    const [observations, tasks, residents, managers] = await Promise.all([
      tx.ltcObservation.findMany({
        where: { organizationId: facility.organizationId, facilityId: facility.id, recordedAt: { gte: start, lt: boundaryAt } },
        include: { residentReference: { select: { displayName: true } } },
        orderBy: { recordedAt: "asc" },
      }),
      tx.task.findMany({
        where: {
          organizationId: facility.organizationId,
          facilityId: facility.id,
          module: "ltc",
          status: { not: "done" },
        },
        orderBy: { createdAt: "asc" },
      }),
      tx.ltcResidentReference.findMany({
        where: { organizationId: facility.organizationId, facilityId: facility.id },
        select: { id: true, displayName: true },
      }),
      managerUserIds(tx, facility.organizationId, facility.id),
    ]);
    const openObservations = await tx.ltcObservation.findMany({
      where: { organizationId: facility.organizationId, facilityId: facility.id, status: { not: "closed" } },
      include: { residentReference: { select: { displayName: true } } },
    });
    const escalations = openObservations.filter((o) => o.escalated);
    const attention = openObservations.filter((o) => o.attentionLevel === "watch" || o.attentionLevel === "escalated");
    // Carried-over tasks (spec §2.3/§11.4 default — derived): open LTC
    // tasks at the facility due before the next shift boundary
    // (boundaryAt + 12 h), or with no due date. Not duplicated — the
    // handover links to the same task rows.
    const nextBoundary = new Date(boundaryAt.getTime() + 12 * 60 * 60 * 1000);
    const carried = tasks.filter((t) => !t.dueAt || t.dueAt.getTime() <= nextBoundary.getTime());
    const managerNames = managers.length
      ? (await tx.user.findMany({ where: { id: { in: managers } }, select: { name: true } })).map((u) => u.name)
      : [];
    const roundLabel = input.outgoingShift === "day" ? "Evening round (8:00 p.m.)" : "Morning round (8:00 a.m.)";

    const itemData = [
      {
        key: "escalations",
        title: "I read the escalations",
        detail:
          escalations.length === 0
            ? "No open escalations at this home."
            : `${escalations.length} open ${escalations.length === 1 ? "escalation" : "escalations"}: ${escalations
                .map((o) => `${o.residentReference.displayName} — ${o.flags.join(", ") || "flagged"}`)
                .join("; ")}.`,
        linkedObservationIds: escalations.map((o) => o.id),
        linkedTaskIds: [] as string[],
      },
      {
        key: "attention",
        title: "I read the residents needing attention",
        detail:
          attention.length === 0
            ? "No residents need attention at this home right now."
            : `${[...new Set(attention.map((o) => o.residentReference.displayName))].length} ${[...new Set(attention.map((o) => o.residentReference.displayName))].length === 1 ? "resident needs" : "residents need"} attention: ${[...new Set(attention.map((o) => o.residentReference.displayName))].join(", ")}.`,
        linkedObservationIds: attention.map((o) => o.id),
        linkedTaskIds: [] as string[],
      },
      {
        key: "carried-tasks",
        title: "I accept the carried-over tasks",
        detail:
          carried.length === 0
            ? "No open tasks carry over to the next shift."
            : `${carried.length} open ${carried.length === 1 ? "task carries" : "tasks carry"} over: ${carried.map((t) => t.title).join("; ")}.`,
        linkedObservationIds: [] as string[],
        linkedTaskIds: carried.map((t) => t.id),
      },
      {
        key: "contacts",
        title: "I know who to call",
        detail:
          managerNames.length === 0
            ? "No facility manager is listed for this home — ask your Organization Admin."
            : `On call: ${managerNames.join(", ")} (Facility Manager).`,
        linkedObservationIds: [] as string[],
        linkedTaskIds: [] as string[],
      },
      {
        key: "med-round",
        title: "I checked the medication-round list",
        detail: `${roundLabel} — ${residents.length} ${residents.length === 1 ? "resident" : "residents"} on the list, list in the med room.`,
        linkedObservationIds: [] as string[],
        linkedTaskIds: [] as string[],
      },
    ];

    let handover;
    if (existing) {
      handover = await tx.ltcShiftHandover.update({
        where: { id: existing.id },
        data: {
          status: "compiled",
          compiledById: ctx.user.id,
          compiledAt: now,
          supervisorNote: input.supervisorNote?.trim() || existing.supervisorNote,
          boundaryAt,
          incomingShift,
        },
      });
      await tx.ltcHandoverItem.deleteMany({ where: { handoverId: existing.id } });
    } else {
      handover = await tx.ltcShiftHandover.create({
        data: {
          organizationId: facility.organizationId,
          facilityId: facility.id,
          shiftDate,
          outgoingShift: input.outgoingShift,
          incomingShift,
          boundaryAt,
          status: "compiled",
          compiledById: ctx.user.id,
          compiledAt: now,
          supervisorNote: input.supervisorNote?.trim() || null,
        },
      });
      await writeAuditEvent(tx, {
        organizationId: facility.organizationId,
        facilityId: facility.id,
        actorId: ctx.user.id,
        action: "handover.create",
        entityType: "LtcShiftHandover",
        entityId: handover.id,
        after: { facility: facility.name, shiftDate: shiftDate.toISOString(), outgoingShift: input.outgoingShift },
      });
    }
    for (let i = 0; i < itemData.length; i++) {
      const item = itemData[i];
      await tx.ltcHandoverItem.create({
        data: {
          organizationId: facility.organizationId,
          handoverId: handover.id,
          itemKey: item.key,
          title: item.title,
          detail: item.detail,
          linkedObservationIds: item.linkedObservationIds,
          linkedTaskIds: item.linkedTaskIds,
          sortOrder: i,
        },
      });
    }
    await writeAuditEvent(tx, {
      organizationId: facility.organizationId,
      facilityId: facility.id,
      actorId: ctx.user.id,
      action: "handover.compile",
      entityType: "LtcShiftHandover",
      entityId: handover.id,
      after: {
        recompile: isRecompile,
        observationsRecorded: observations.length,
        escalations: escalations.length,
        attentionResidents: [...new Set(attention.map((o) => o.residentReferenceId))].length,
        carriedTasks: carried.length,
      },
    });
    // Notify the incoming shift staff with facility access
    // (pointer-only — never resident names or flag detail).
    const incoming = await listAssigneesForFacility(tx, facility.organizationId, facility.id);
    for (const person of incoming) {
      if (person.id === ctx.user.id) continue;
      await createNotification(tx, facility.organizationId, ctx.user.id, {
        userId: person.id,
        kind: "action",
        text: "A shift handover is ready to review. Open LTC Operations to see it.",
        targetScreen: `/app/ltc/handovers/${handover.id}`,
        targetEntityId: handover.id,
      });
    }
    return handover;
  });
  return { id: compiled.id, status: compiled.status };
}

// ---------- Read (list + detail) ----------

export interface HandoverListFilters {
  facilityId?: string;
  status?: string; // all | draft | compiled | signed | unsigned
  period?: string; // all | week | month
}

export interface HandoverListRow {
  id: string | null; // null for a derived "no handover compiled" boundary
  facilityId: string;
  facilityName: string;
  shiftDate: Date;
  outgoingShift: string;
  incomingShift: string;
  boundaryAt: Date;
  status: string; // draft | compiled | signed | unsigned (derived)
  acknowledgedCount: number;
  escalationsCount: number;
  carriedTasksCount: number;
  derived: boolean;
}

/** Handover list: compiled rows + derived "Unsigned — no handover
 *  compiled" rows for shift boundaries in the last 7 days. */
export async function listHandovers(
  db: PrismaClient,
  ctx: SessionContext,
  filters: HandoverListFilters = {},
  now: Date = new Date(),
): Promise<HandoverListRow[]> {
  if (!hasPermission(ctx.user.roles, "handovers", "read")) return [];
  const allowed = await facilityIdsFor(db, ctx);
  const status = filters.status ?? "";
  const range = filters.period === "week" ? { from: new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000), to: now } : filters.period === "month" ? { from: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), to: now } : null;
  const handovers = await db.ltcShiftHandover.findMany({
    where: {
      organizationId: ctx.user.organizationId,
      facilityId: { in: allowed },
      ...(filters.facilityId && allowed.includes(filters.facilityId) ? { facilityId: filters.facilityId } : {}),
      ...(range ? { boundaryAt: { gte: range.from, lte: range.to } } : {}),
    },
    orderBy: { boundaryAt: "desc" },
    include: {
      facility: true,
      items: true,
      acknowledgements: { select: { id: true } },
    },
  });
  const rows: HandoverListRow[] = handovers.map((h) => ({
    id: h.id,
    facilityId: h.facilityId,
    facilityName: h.facility?.name ?? "—",
    shiftDate: h.shiftDate,
    outgoingShift: h.outgoingShift,
    incomingShift: h.incomingShift,
    boundaryAt: h.boundaryAt,
    status: h.status,
    acknowledgedCount: h.acknowledgements.length,
    escalationsCount: h.items.find((i) => i.itemKey === "escalations")?.linkedObservationIds.length ?? 0,
    carriedTasksCount: h.items.find((i) => i.itemKey === "carried-tasks")?.linkedTaskIds.length ?? 0,
    derived: false,
  }));
  // Derived unsigned boundaries (last 7 days, no compiled handover).
  if (status !== "draft" && status !== "compiled" && status !== "signed") {
    const boundaries = await shiftBoundaries(db, ctx, 7, now);
    const existingKeys = new Set(
      handovers.map((h) => `${h.facilityId}|${h.shiftDate.toISOString().slice(0, 10)}|${h.outgoingShift}`),
    );
    const facilities = await db.facility.findMany({
      where: { organizationId: ctx.user.organizationId, id: { in: allowed }, kind: "ltc" },
      select: { id: true, name: true },
    });
    const nameById = new Map(facilities.map((f) => [f.id, f.name]));
    for (const b of boundaries) {
      const key = `${b.facilityId}|${b.shiftDate.toISOString().slice(0, 10)}|${b.outgoingShift}`;
      if (existingKeys.has(key)) continue;
      if (filters.facilityId && b.facilityId !== filters.facilityId) continue;
      if (range && (b.boundaryAt < range.from || b.boundaryAt > range.to)) continue;
      rows.push({
        id: null,
        facilityId: b.facilityId,
        facilityName: nameById.get(b.facilityId) ?? "—",
        shiftDate: b.shiftDate,
        outgoingShift: b.outgoingShift,
        incomingShift: b.incomingShift,
        boundaryAt: b.boundaryAt,
        status: "unsigned",
        acknowledgedCount: 0,
        escalationsCount: 0,
        carriedTasksCount: 0,
        derived: true,
      });
    }
  }
  const filtered = rows.filter((r) =>
    status === "unsigned" ? r.status !== "signed" : status ? r.status === status : true,
  );
  return filtered.sort((a, b) => b.boundaryAt.getTime() - a.boundaryAt.getTime());
}

export async function getHandoverDetail(db: PrismaClient, ctx: SessionContext, handoverId: string, now: Date = new Date()) {
  if (!hasPermission(ctx.user.roles, "handovers", "read")) {
    throw new PermissionDeniedError("handovers.read", "Your role does not allow reading handovers.");
  }
  const handover = await loadHandover(db, ctx, handoverId);
  const [observations, tasks, residentsNeedingAttention] = await Promise.all([
    db.ltcObservation.findMany({
      where: {
        organizationId: ctx.user.organizationId,
        facilityId: handover.facilityId,
        recordedAt: { gte: new Date(handover.boundaryAt.getTime() - 12 * 60 * 60 * 1000), lt: handover.boundaryAt },
      },
      include: { residentReference: { select: { displayName: true, roomLabel: true } } },
      orderBy: { recordedAt: "desc" },
    }),
    db.task.findMany({
      where: {
        organizationId: ctx.user.organizationId,
        facilityId: handover.facilityId,
        module: "ltc",
        status: { not: "done" },
      },
      orderBy: { createdAt: "asc" },
      include: { assignee: { select: { id: true, name: true } } },
    }),
    db.ltcObservation.findMany({
      where: {
        organizationId: ctx.user.organizationId,
        facilityId: handover.facilityId,
        status: { not: "closed" },
        OR: [{ attentionLevel: "watch" }, { attentionLevel: "escalated" }],
      },
      include: { residentReference: { select: { displayName: true, roomLabel: true } } },
      orderBy: { recordedAt: "desc" },
    }),
  ]);
  const escalations = observations.filter((o) => o.escalated);
  const openEscalations = await db.ltcObservation.findMany({
    where: { organizationId: ctx.user.organizationId, facilityId: handover.facilityId, escalated: true, status: { not: "closed" } },
    include: { residentReference: { select: { displayName: true, roomLabel: true } } },
  });
  const ackByItem = new Map(handover.acknowledgements.map((a) => [a.itemKey, a]));
  const canCompile = hasPermission(ctx.user.roles, "handovers", "create");
  const canAcknowledge = hasPermission(ctx.user.roles, "handovers", "approve");
  const canSignOutgoing = hasPermission(ctx.user.roles, "handovers", "create");
  const allAcknowledged = HANDOVER_ITEMS.every((i) => ackByItem.has(i.key));
  return {
    handover,
    items: handover.items,
    acknowledgements: handover.acknowledgements,
    ackByItem,
    observations,
    escalations: openEscalations,
    attentionResidents: residentsNeedingAttention,
    carriedTasks: tasks,
    recordedThisShift: observations.length,
    canCompile,
    canAcknowledge,
    canSignOutgoing,
    canSignIncoming: canAcknowledge,
    allAcknowledged,
    outgoingSigned: !!handover.outgoingSignedAt,
    reviewStates: new Map(observations.map((o) => [o.id, observationReviewState(o, now)])),
  };
}

/** Supervisor view: per-facility signed state + open escalations,
 *  read from the SAME rows as the LTC lists (spec §2.5 — the
 *  supervisor view reconciles by construction). */
export async function handoverSupervisorView(
  db: PrismaClient,
  ctx: SessionContext,
  now: Date = new Date(),
): Promise<{
  facilities: {
    facilityId: string;
    facilityName: string;
    latestBoundary: Date | null;
    latestStatus: string;
    latestHandoverId: string | null;
    openEscalations: number;
    signedCount7d: number;
    unsignedCount7d: number;
    acknowledgedBy: { name: string; at: Date }[];
  }[];
}> {
  if (!hasPermission(ctx.user.roles, "handovers", "read")) {
    throw new PermissionDeniedError("handovers.read", "Your role does not allow reading handovers.");
  }
  const allowed = await facilityIdsFor(db, ctx);
  const facilities = await db.facility.findMany({
    where: { organizationId: ctx.user.organizationId, id: { in: allowed }, kind: "ltc" },
    orderBy: { name: "asc" },
  });
  const handovers = await db.ltcShiftHandover.findMany({
    where: { organizationId: ctx.user.organizationId, facilityId: { in: allowed } },
    orderBy: { boundaryAt: "desc" },
    include: { acknowledgements: { include: { acknowledgedBy: { select: { name: true } } } } },
  });
  const escalations = await db.ltcObservation.findMany({
    where: { organizationId: ctx.user.organizationId, facilityId: { in: allowed }, escalated: true, status: { not: "closed" } },
    select: { facilityId: true },
  });
  const boundaries = await shiftBoundaries(db, ctx, 7, now);
  const result = [];
  for (const f of facilities) {
    const facHandovers = handovers.filter((h) => h.facilityId === f.id);
    const latest = facHandovers[0] ?? null;
    const facBoundaries = boundaries.filter((b) => b.facilityId === f.id);
    const signedKeys = new Set(facHandovers.filter((h) => h.status === "signed").map((h) => `${h.shiftDate.toISOString().slice(0, 10)}|${h.outgoingShift}`));
    const unsigned = facBoundaries.filter((b) => !signedKeys.has(`${b.shiftDate.toISOString().slice(0, 10)}|${b.outgoingShift}`)).length;
    result.push({
      facilityId: f.id,
      facilityName: f.name,
      latestBoundary: latest?.boundaryAt ?? null,
      latestStatus: latest?.status ?? "unsigned",
      latestHandoverId: latest?.id ?? null,
      openEscalations: escalations.filter((e) => e.facilityId === f.id).length,
      signedCount7d: facHandovers.filter((h) => h.status === "signed" && h.incomingSignedAt && h.incomingSignedAt >= new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)).length,
      unsignedCount7d: unsigned,
      // Staff coverage is derived from compiled handovers only — the
      // people who acknowledged the latest handover. If the latest
      // handover has no acknowledgements, the row is omitted upstream
      // (no invented coverage figure).
      acknowledgedBy: (latest?.acknowledgements ?? []).map((a) => ({
        name: a.acknowledgedBy?.name ?? "Unknown",
        at: a.acknowledgedAt,
      })),
    });
  }
  return { facilities: result };
}

// ---------- Acknowledge + sign ----------

export async function acknowledgeHandoverItem(
  db: PrismaClient,
  ctx: SessionContext,
  handoverId: string,
  itemKey: string,
): Promise<void> {
  needAcknowledge(ctx);
  if (!(HANDOVER_ITEM_KEYS as readonly string[]).includes(itemKey)) throw new Error("Choose one of the five handover items to acknowledge.");
  const handover = await loadHandover(db, ctx, handoverId);
  if (handover.status === "signed") throw new Error("This handover is signed — it cannot be changed.");
  if (handover.status === "draft") throw new Error("Compile this handover first — there is nothing to acknowledge yet.");
  const item = handover.items.find((i) => i.itemKey === itemKey);
  if (!item) throw new Error("That item is not on this handover.");
  const existing = handover.acknowledgements.find((a) => a.itemKey === itemKey);
  if (existing) {
    throw new Error(`This item was already acknowledged by ${existing.acknowledgedBy?.name ?? "someone"} — one acknowledgement per item.`);
  }
  const now = new Date();
  await withTransactionRetry(db, async (tx) => {
    await tx.ltcHandoverAcknowledgement.create({
      data: {
        organizationId: handover.organizationId,
        handoverId,
        itemKey,
        acknowledgedById: ctx.user.id,
        acknowledgedAt: now,
      },
    });
    await writeAuditEvent(tx, {
      organizationId: handover.organizationId,
      facilityId: handover.facilityId,
      actorId: ctx.user.id,
      action: "handover.acknowledge",
      entityType: "LtcShiftHandover",
      entityId: handoverId,
      after: { itemKey, itemTitle: item.title },
    });
  });
}

export async function signHandoverOutgoing(db: PrismaClient, ctx: SessionContext, handoverId: string): Promise<void> {
  needOutgoingSign(ctx);
  const handover = await loadHandover(db, ctx, handoverId);
  if (handover.status === "signed") throw new Error("This handover is already signed.");
  if (handover.status === "draft") throw new Error("Compile this handover first — there is nothing to sign yet.");
  if (handover.outgoingSignedAt) throw new Error("The outgoing shift already signed this handover.");
  const now = new Date();
  await withTransactionRetry(db, async (tx) => {
    await tx.ltcShiftHandover.update({
      where: { id: handoverId },
      data: { outgoingSignedById: ctx.user.id, outgoingSignedAt: now },
    });
    await writeAuditEvent(tx, {
      organizationId: handover.organizationId,
      facilityId: handover.facilityId,
      actorId: ctx.user.id,
      action: "handover.sign-outgoing",
      entityType: "LtcShiftHandover",
      entityId: handoverId,
      after: { signedAt: now.toISOString() },
    });
  });
}

export async function signHandoverIncoming(db: PrismaClient, ctx: SessionContext, handoverId: string): Promise<void> {
  needAcknowledge(ctx);
  const handover = await loadHandover(db, ctx, handoverId);
  if (handover.status === "signed") throw new Error("This handover is already signed.");
  if (handover.status === "draft") throw new Error("Compile this handover first — there is nothing to sign yet.");
  if (!handover.outgoingSignedAt) {
    throw new Error("The outgoing shift has not signed yet — the incoming signature comes after the outgoing one.");
  }
  const acked = new Set(handover.acknowledgements.map((a) => a.itemKey));
  const missing = HANDOVER_ITEMS.filter((i) => !acked.has(i.key));
  if (missing.length > 0) {
    throw new Error(
      `All 5 items must be acknowledged before signing — still missing: ${missing.map((i) => i.title).join(", ")}.`,
    );
  }
  const now = new Date();
  await withTransactionRetry(db, async (tx) => {
    await tx.ltcShiftHandover.update({
      where: { id: handoverId },
      data: { incomingSignedById: ctx.user.id, incomingSignedAt: now, status: "signed" },
    });
    await writeAuditEvent(tx, {
      organizationId: handover.organizationId,
      facilityId: handover.facilityId,
      actorId: ctx.user.id,
      action: "handover.sign-incoming",
      entityType: "LtcShiftHandover",
      entityId: handoverId,
      after: { signedAt: now.toISOString() },
    });
    // Notify the compiler (pointer-only).
    if (handover.compiledById && handover.compiledById !== ctx.user.id) {
      await createNotification(tx, handover.organizationId, ctx.user.id, {
        userId: handover.compiledById,
        kind: "info",
        text: "A shift handover was signed. Open LTC Operations to see it.",
        targetScreen: `/app/ltc/handovers/${handoverId}`,
        targetEntityId: handoverId,
      });
    }
  });
}

// ---------- Correction (new observation, never a mutation) ----------

/**
 * A correction after signing is recorded as a NEW observation linked
 * to the handover + audit `handover.correction` — never a mutation
 * of the signed record. The observation is recorded through the
 * normal path (resident + topic/note gate, recorder confirm in the
 * UI); the link lives in the audit event and in the note prefix the
 * caller supplies.
 */
export async function recordHandoverCorrection(
  db: PrismaClient,
  ctx: SessionContext,
  handoverId: string,
  input: { residentReferenceId: string; topics?: string[]; flags?: string[]; note: string },
): Promise<{ observationId: string }> {
  const handover = await loadHandover(db, ctx, handoverId);
  const { recordObservation } = await import("./observations");
  const { id } = await recordObservation(db, ctx, {
    residentReferenceId: input.residentReferenceId,
    topics: input.topics,
    flags: input.flags,
    note: input.note,
    shiftLabel: `Correction — handover ${handover.shiftDate.toISOString().slice(0, 10)} ${handover.outgoingShift} → ${handover.incomingShift}`,
  });
  await withTransactionRetry(db, async (tx) => {
    await writeAuditEvent(tx, {
      organizationId: handover.organizationId,
      facilityId: handover.facilityId,
      actorId: ctx.user.id,
      action: "handover.correction",
      entityType: "LtcShiftHandover",
      entityId: handoverId,
      after: { observationId: id, handoverStatus: handover.status },
    });
  });
  return { observationId: id };
}
