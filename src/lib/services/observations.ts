// HealthOS LTC observation service — Phase 4.
// An LtcObservation is ADMIN coordination of something a caregiver
// noticed about a resident, never a clinical record: plain-language
// topics/flags + a note, written and confirmed by the human recorder.
// No AI extraction runs on observations (no new AI job kind); the
// typed observation IS the structured record.
//
// Lifecycle (spec PHASE4-LTC-SPEC.md §2.1):
//   record  — Care Staff / Clinician / Manager / Admin at the
//             facility; resident + >= 1 topic OR a non-empty note;
//             nothing saves until the recorder passes the confirm
//             step (the wizard enforces it client-side; the server
//             re-validates). Unflagged observations are `reviewed` at
//             save — the recorder is the human who verified the entry,
//             so they never sit in a review queue.
//   review  — Manager/Admin only, for flagged observations; sets /
//             confirms the attention level, decides follow-up
//             (no-action / create task / escalate). A fall-flagged
//             observation cannot close unreviewed.
//   edit    — recorder (own, while `recorded`) or Manager/Admin.
//             No in-place rewrite of a reviewed observation: an edit
//             after review writes a LtcObservationVersion row; the
//             original stays readable (version 1 = as reviewed).
//   close   — Manager/Admin or the reviewer; ALL linked tasks done
//             OR the reviewer recorded no-action; the open-task count
//             in the refusal is computed live (total - done, M1).
//             Closes the linked workflow instance from its last step.
//   reopen  — Manager/Admin only, reason required, audited.
//
// Review state is DERIVED on read (recordedAt + reviewedAt + flags),
// never stored. Review targets (spec §1 proposed defaults): fall
// <= 4 working hours, other flags <= 1 business day — calendar time
// (no care-home hours calendar exists, same assumption as Phase 3).
//
// FLAG TAXONOMY — PROPOSAL ONLY (spec §3): a safe default for the
// synthetic demo. A clinically reviewed list is still owed before any
// real use. Flags route an observation to a human; they never trigger
// a clinical action, a care instruction, or an automatic task —
// except the fall flag's review + notification routing. Medication,
// infection/diagnosis, vital-sign and pain-score flags are
// deliberately NOT in the taxonomy.
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTransactionRetry } from "../db";
import type { SessionContext } from "../auth";
import { hasPermission, PermissionDeniedError } from "../permissions";
import { facilityIdsFor, requireFacilityAccess, requireOrgAccess } from "../access";
import { writeAuditEvent } from "../audit";
import { notifyManagers } from "./notifications";
import { autoAdvanceForObservation, templateSteps } from "./workflows";
import { periodRange } from "./referrals";
import { shiftBoundaries } from "./handovers";

type Db = PrismaClient | Prisma.TransactionClient;

/** Topics (multi-select, design pack screen 04). */
export const OBSERVATION_TOPICS = ["Eating", "Mobility", "Mood", "Skin", "Sleep", "Fall"] as const;

/** Attention flags (multi-select, plain language). */
export const OBSERVATION_FLAGS = [
  "Fall",
  "Eating much less",
  "Skin change",
  "Mood change",
  "Sleep disturbance",
  "Mobility change",
  "Confusion / not themselves",
  "Refusing care",
  "Wandering / restless",
] as const;

export const FALL_FLAG = "Fall";
export const FALL_REVIEW_TARGET_MS = 4 * 60 * 60 * 1000; // 4 working hours
export const FLAG_REVIEW_TARGET_MS = 24 * 60 * 60 * 1000; // 1 business day

export const OBSERVATION_STATUSES = ["recorded", "reviewed", "closed"] as const;
export const ATTENTION_LEVELS = ["none", "watch", "escalated"] as const;

export const HOW_SOON_OPTIONS = ["Today", "Tomorrow", "This week"] as const;

/** Review decisions at the review step. */
export const REVIEW_DECISIONS = ["no-action", "task", "escalate"] as const;

// ---------- Pure helpers (unit-tested, no DB) ----------

/** A calendar date stored as UTC midnight of the chosen day. */
export function utcMidnight(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function addDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * 24 * 60 * 60 * 1000);
}

/** Toronto calendar parts of an instant (year/month/day/weekday). */
export function torontoDateParts(now: Date): { year: number; month: number; day: number; weekday: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const weekdayName = get("weekday");
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(weekdayName);
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    weekday: weekday < 0 ? 0 : weekday,
  };
}

/**
 * "How soon?" -> due date (spec §2.3 proposed default): Today = end
 * of the current Toronto day, Tomorrow = end of next Toronto day,
 * This week = end of the current Toronto week (Sunday). Stored as
 * UTC midnight of the chosen Toronto calendar day, the app's
 * due-date convention (src/lib/dates.ts) — the day shown is the day
 * the creator picked, never the day before.
 */
export function dueDateForHowSoon(howSoon: string, now: Date = new Date()): Date {
  const { year, month, day, weekday } = torontoDateParts(now);
  if (howSoon === "Tomorrow") return new Date(Date.UTC(year, month - 1, day + 1));
  if (howSoon === "This week") {
    const daysUntilSunday = (7 - weekday) % 7;
    return new Date(Date.UTC(year, month - 1, day + daysUntilSunday));
  }
  return new Date(Date.UTC(year, month - 1, day));
}

/** Attention level derived from flags: fall -> escalated, any flag -> watch, none -> none. */
export function attentionLevelFor(flags: string[]): "none" | "watch" | "escalated" {
  if (flags.includes(FALL_FLAG)) return "escalated";
  if (flags.length > 0) return "watch";
  return "none";
}

/** Review target for an observation: fall 4h, other flags 24h (calendar time). */
export function reviewTargetFor(flags: string[], recordedAt: Date): Date {
  const ms = flags.includes(FALL_FLAG) ? FALL_REVIEW_TARGET_MS : FLAG_REVIEW_TARGET_MS;
  return new Date(recordedAt.getTime() + ms);
}

export interface ObservationReviewState {
  /** Null for unflagged observations (no review target). */
  targetAt: Date | null;
  overdue: boolean;
  overdueByMs: number;
  /** "reviewed" once reviewed/closed; "overdue" past target; "waiting" otherwise. */
  state: "waiting" | "overdue" | "reviewed" | "none";
}

export function observationReviewState(
  obs: { status: string; flags: string[]; recordedAt: Date; reviewedAt: Date | null },
  now: Date = new Date(),
): ObservationReviewState {
  if (obs.status === "reviewed" || obs.status === "closed") {
    return { targetAt: obs.flags.length > 0 ? reviewTargetFor(obs.flags, obs.recordedAt) : null, overdue: false, overdueByMs: 0, state: "reviewed" };
  }
  if (obs.flags.length === 0) return { targetAt: null, overdue: false, overdueByMs: 0, state: "none" };
  const targetAt = reviewTargetFor(obs.flags, obs.recordedAt);
  const overdue = now.getTime() > targetAt.getTime();
  return { targetAt, overdue, overdueByMs: overdue ? now.getTime() - targetAt.getTime() : 0, state: overdue ? "overdue" : "waiting" };
}

/** "Overdue review by 3 h" / "Review within 4 h" — the list/detail review line. */
export function reviewStateLabel(state: ObservationReviewState): string {
  if (state.state === "reviewed") return "Reviewed";
  if (state.state === "none") return "No review needed";
  if (!state.targetAt) return "Waiting for review";
  if (state.overdue) {
    const hours = Math.floor(state.overdueByMs / (60 * 60 * 1000));
    const days = Math.floor(hours / 24);
    if (days >= 1) return `Overdue review by ${days} ${days === 1 ? "day" : "days"}`;
    return `Overdue review by ${Math.max(1, hours)} ${hours === 1 ? "hour" : "hours"}`;
  }
  const msLeft = state.targetAt.getTime() - Date.now();
  const hoursLeft = Math.ceil(msLeft / (60 * 60 * 1000));
  if (hoursLeft <= 4) return `Review within ${hoursLeft} ${hoursLeft === 1 ? "hour" : "hours"}`;
  return "Waiting for review";
}

// ---------- Access helpers ----------

function needCreate(ctx: SessionContext): void {
  if (!hasPermission(ctx.user.roles, "observations", "create")) {
    throw new PermissionDeniedError(
      "observations.create",
      "Only Care Staff, a Clinician, a Facility Manager or an Organization Admin can record an observation.",
    );
  }
}

function needReview(ctx: SessionContext): void {
  if (!hasPermission(ctx.user.roles, "observations", "approve")) {
    throw new PermissionDeniedError(
      "observations.approve",
      "Only a Facility Manager or Organization Admin can review a flagged observation.",
    );
  }
}

function needUpdate(ctx: SessionContext): void {
  if (!hasPermission(ctx.user.roles, "observations", "update")) {
    throw new PermissionDeniedError(
      "observations.update",
      "Only a Facility Manager or Organization Admin can do this.",
    );
  }
}

async function checkObservationAccess(
  db: Db,
  ctx: SessionContext,
  obs: { organizationId: string; facilityId: string },
): Promise<void> {
  requireOrgAccess(ctx, obs.organizationId);
  if (ctx.user.roles.includes("Organization Admin")) return;
  const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
  requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), obs.facilityId);
}

async function loadObservation(db: Db, ctx: SessionContext, observationId: string) {
  const obs = await db.ltcObservation.findUnique({
    where: { id: observationId },
    include: {
      residentReference: true,
      recordedBy: { select: { id: true, name: true } },
      reviewedBy: { select: { id: true, name: true } },
      closedBy: { select: { id: true, name: true } },
    },
  });
  if (!obs) throw new Error("Observation not found.");
  await checkObservationAccess(db, ctx, obs);
  return obs;
}

function validateTopicsFlags(topics: string[], flags: string[]): void {
  for (const t of topics) {
    if (!(OBSERVATION_TOPICS as readonly string[]).includes(t)) throw new Error(`Unknown topic: ${t}.`);
  }
  for (const f of flags) {
    if (!(OBSERVATION_FLAGS as readonly string[]).includes(f)) throw new Error(`Unknown flag: ${f}.`);
  }
}

// ---------- Record ----------

export interface RecordObservationInput {
  residentReferenceId: string;
  topics?: string[];
  flags?: string[];
  note?: string;
  shiftLabel?: string;
  recordedAt?: Date;
}

export async function recordObservation(
  db: PrismaClient,
  ctx: SessionContext,
  input: RecordObservationInput,
): Promise<{ id: string; status: string }> {
  needCreate(ctx);
  const resident = await db.ltcResidentReference.findUnique({ where: { id: input.residentReferenceId } });
  if (!resident) throw new Error("Choose a resident first.");
  requireOrgAccess(ctx, resident.organizationId);
  if (!ctx.user.roles.includes("Organization Admin")) {
    const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
    requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), resident.facilityId);
  }
  const topics = (input.topics ?? []).map((t) => t.trim()).filter(Boolean);
  const flags = (input.flags ?? []).map((f) => f.trim()).filter(Boolean);
  validateTopicsFlags(topics, flags);
  const note = (input.note ?? "").trim();
  // Design pack obsGate: an empty observation is refused.
  if (topics.length === 0 && !note) {
    throw new Error("An observation needs at least one topic or a note — say what was noticed.");
  }
  const attentionLevel = attentionLevelFor(flags);
  const escalated = attentionLevel === "escalated";
  const flagged = flags.length > 0;
  const now = input.recordedAt ?? new Date();
  const created = await withTransactionRetry(db, async (tx) => {
    const obs = await tx.ltcObservation.create({
      data: {
        organizationId: resident.organizationId,
        facilityId: resident.facilityId,
        residentReferenceId: resident.id,
        topics,
        flags,
        attentionLevel,
        escalated,
        note,
        recordedById: ctx.user.id,
        recordedAt: now,
        shiftLabel: input.shiftLabel?.trim() || null,
        // Routine unflagged observations are complete at the
        // recorder's confirm step — the recorder verified the entry.
        status: flagged ? "recorded" : "reviewed",
        reviewedById: flagged ? null : ctx.user.id,
        reviewedAt: flagged ? null : now,
        reviewNote: flagged ? null : "Routine — no flags, complete at the recorder's confirm step.",
      },
    });
    // Auto-start the seeded "Observation follow-up" instance
    // (unchanged template), with context.observationId.
    const template = await tx.workflowTemplate.findFirst({
      where: { organizationId: resident.organizationId, name: "Observation follow-up", active: true },
    });
    let instanceId: string | null = null;
    if (template) {
      const steps = templateSteps(template.definition);
      const createdInstance = await tx.workflowInstance.create({
        data: {
          organizationId: resident.organizationId,
          facilityId: resident.facilityId,
          templateId: template.id,
          status: "running",
          currentStep: steps[0]?.id ?? "recorded",
          context: { observationId: obs.id, source: "observation-record" } as Prisma.InputJsonValue,
          startedById: ctx.user.id,
        },
      });
      instanceId = createdInstance.id;
      await writeAuditEvent(tx, {
        organizationId: resident.organizationId,
        facilityId: resident.facilityId,
        actorId: ctx.user.id,
        action: "workflow.start",
        entityType: "WorkflowInstance",
        entityId: createdInstance.id,
        after: { template: template.name, step: steps[0]?.id ?? "recorded", auto: true, observationId: obs.id },
      });
      await tx.ltcObservation.update({ where: { id: obs.id }, data: { workflowInstanceId: instanceId } });
    }
    await writeAuditEvent(tx, {
      organizationId: resident.organizationId,
      facilityId: resident.facilityId,
      actorId: ctx.user.id,
      action: "observation.create",
      entityType: "LtcObservation",
      entityId: obs.id,
      after: {
        resident: resident.displayName,
        topics,
        flags,
        attentionLevel,
        escalated,
        status: obs.status,
        workflowInstanceId: instanceId,
      },
    });
    // Fall flag = mandatory review + escalation: notify the Facility
    // Manager(s), pointer-only (never a resident name or flag detail).
    if (flags.includes(FALL_FLAG)) {
      await notifyManagers(
        tx,
        resident.organizationId,
        ctx.user.id,
        resident.facilityId,
        "An observation needs urgent review. Open LTC Operations to see it.",
        `/app/ltc/observations/${obs.id}`,
        obs.id,
      );
    }
    // Unflagged at save: the instance advances straight to the last
    // actionable step (nothing to follow up), so the close gate can
    // pass without a review queue entry.
    if (instanceId) await autoAdvanceForObservation(tx, ctx, obs.id);
    return obs;
  });
  return { id: created.id, status: created.status };
}

// ---------- Read (list + detail) ----------

export interface ObservationListFilters {
  q?: string;
  status?: string; // all | open | needs-review | reviewed | closed
  attention?: string; // all | watch | escalated | needs-attention
  facilityId?: string;
  period?: string; // all | week | month
}

export interface ObservationListRow {
  id: string;
  status: string;
  topics: string[];
  flags: string[];
  attentionLevel: string;
  escalated: boolean;
  note: string;
  recordedAt: Date;
  reviewedAt: Date | null;
  reviewedByName: string | null;
  recordedByName: string;
  residentName: string;
  roomLabel: string | null;
  facilityId: string;
  facilityName: string;
  tasksTotal: number;
  tasksDone: number;
  workflowStep: string | null;
  review: ObservationReviewState;
}

/** Facility-scoped observation list, review state derived per row. No-role users see nothing. */
export async function listObservations(
  db: PrismaClient,
  ctx: SessionContext,
  filters: ObservationListFilters = {},
  now: Date = new Date(),
): Promise<ObservationListRow[]> {
  if (!hasPermission(ctx.user.roles, "observations", "read")) return [];
  const allowed = await facilityIdsFor(db, ctx);
  const range = periodRange(filters.period ?? "all", now);
  const status = filters.status ?? "";
  const attention = filters.attention ?? "";
  const where: Prisma.LtcObservationWhereInput = {
    organizationId: ctx.user.organizationId,
    facilityId: { in: allowed },
    ...(filters.facilityId && allowed.includes(filters.facilityId) ? { facilityId: filters.facilityId } : {}),
    ...(range ? { recordedAt: { gte: range.from, lte: range.to } } : {}),
    ...(status === "closed" ? { status: "closed" } : status === "reviewed" ? { status: "reviewed" } : {}),
    ...(attention === "watch" ? { attentionLevel: "watch" } : attention === "escalated" ? { attentionLevel: "escalated" } : {}),
  };
  const observations = await db.ltcObservation.findMany({
    where,
    orderBy: [{ recordedAt: "desc" }],
    include: {
      residentReference: true,
      facility: true,
      recordedBy: { select: { name: true } },
      reviewedBy: { select: { name: true } },
      workflowInstance: { select: { currentStep: true } },
    },
  });
  const ids = observations.map((o) => o.id);
  const tasks = ids.length
    ? await db.task.findMany({
        where: { organizationId: ctx.user.organizationId, relatedEntityType: "observation", relatedEntityId: { in: ids } },
        select: { relatedEntityId: true, status: true },
      })
    : [];
  const tasksByObs = new Map<string, { total: number; done: number }>();
  for (const t of tasks) {
    const key = t.relatedEntityId!;
    const cur = tasksByObs.get(key) ?? { total: 0, done: 0 };
    cur.total += 1;
    if (t.status === "done") cur.done += 1;
    tasksByObs.set(key, cur);
  }
  const q = (filters.q ?? "").trim().toLowerCase();
  const rows: ObservationListRow[] = observations.map((o) => {
    const counts = tasksByObs.get(o.id) ?? { total: 0, done: 0 };
    return {
      id: o.id,
      status: o.status,
      topics: o.topics,
      flags: o.flags,
      attentionLevel: o.attentionLevel,
      escalated: o.escalated,
      note: o.note,
      recordedAt: o.recordedAt,
      reviewedAt: o.reviewedAt,
      reviewedByName: o.reviewedBy?.name ?? null,
      recordedByName: o.recordedBy?.name ?? "Unknown",
      residentName: o.residentReference.displayName,
      roomLabel: o.residentReference.roomLabel,
      facilityId: o.facilityId,
      facilityName: o.facility?.name ?? "—",
      tasksTotal: counts.total,
      tasksDone: counts.done,
      workflowStep: o.workflowInstance?.currentStep ?? null,
      review: observationReviewState(o, now),
    };
  });
  // "Needs review" = flagged and still recorded; "open" = recorded or
  // reviewed; "needs-attention" = open watch/escalated. These are
  // derived states, so they filter after the read (same shape as the
  // Phase 3 SLA filter).
  const filtered = rows
    .filter((r) => (status === "needs-review" ? r.status === "recorded" && r.flags.length > 0 : status === "open" ? r.status !== "closed" : true))
    .filter((r) => (attention === "needs-attention" ? r.status !== "closed" && (r.attentionLevel === "watch" || r.attentionLevel === "escalated") : true))
    .filter((r) =>
      q
        ? `${r.residentName} ${r.roomLabel ?? ""} ${r.note} ${r.topics.join(" ")} ${r.flags.join(" ")}`.toLowerCase().includes(q)
        : true,
    );
  // Flagged unreviewed first (overdue first), then newest.
  const rank = (r: ObservationListRow) => (r.status === "recorded" && r.flags.length > 0 ? (r.review.overdue ? 0 : 1) : 2);
  return filtered.sort((a, b) => rank(a) - rank(b) || b.recordedAt.getTime() - a.recordedAt.getTime());
}

export async function getObservationDetail(db: PrismaClient, ctx: SessionContext, observationId: string, now: Date = new Date()) {
  if (!hasPermission(ctx.user.roles, "observations", "read")) {
    throw new PermissionDeniedError("observations.read", "Your role does not allow reading observations.");
  }
  const obs = await loadObservation(db, ctx, observationId);
  const [tasks, versions, linkedWorkflow] = await Promise.all([
    db.task.findMany({
      where: { organizationId: ctx.user.organizationId, relatedEntityType: "observation", relatedEntityId: observationId },
      orderBy: { createdAt: "asc" },
      include: { assignee: { select: { id: true, name: true } } },
    }),
    db.ltcObservationVersion.findMany({
      where: { organizationId: ctx.user.organizationId, observationId },
      orderBy: { versionNo: "asc" },
      include: { editedBy: { select: { id: true, name: true } } },
    }),
    obs.workflowInstanceId
      ? db.workflowInstance.findUnique({ where: { id: obs.workflowInstanceId }, include: { template: true } })
      : null,
  ]);
  const taskEvents = tasks.length
    ? await db.taskEvent.findMany({
        where: { organizationId: ctx.user.organizationId, taskId: { in: tasks.map((t) => t.id) } },
        orderBy: { at: "asc" },
        include: { actor: { select: { id: true, name: true } } },
      })
    : [];
  const tasksTotal = tasks.length;
  const tasksDone = tasks.filter((t) => t.status === "done").length;
  const isRecorder = obs.recordedById === ctx.user.id;
  return {
    observation: obs,
    resident: obs.residentReference,
    recordedByName: obs.recordedBy?.name ?? "Unknown",
    reviewedByName: obs.reviewedBy?.name ?? null,
    closedByName: obs.closedBy?.name ?? null,
    tasks,
    taskEvents,
    versions,
    workflow: linkedWorkflow,
    tasksTotal,
    tasksDone,
    openTasks: tasksTotal - tasksDone,
    review: observationReviewState(obs, now),
    canReview: hasPermission(ctx.user.roles, "observations", "approve"),
    canManage: hasPermission(ctx.user.roles, "observations", "update"),
    canEdit:
      hasPermission(ctx.user.roles, "observations", "update") ||
      (isRecorder && obs.status === "recorded"),
    canCreateTask:
      hasPermission(ctx.user.roles, "observations", "read") && hasPermission(ctx.user.roles, "tasks", "create"),
  };
}

/** Facility-scoped residents (for the wizard picker). */
export async function listResidents(db: PrismaClient, ctx: SessionContext, facilityId?: string) {
  if (!hasPermission(ctx.user.roles, "observations", "read")) return [];
  const allowed = await facilityIdsFor(db, ctx);
  return db.ltcResidentReference.findMany({
    where: {
      organizationId: ctx.user.organizationId,
      facilityId: { in: allowed },
      ...(facilityId && allowed.includes(facilityId) ? { facilityId } : {}),
    },
    orderBy: { displayName: "asc" },
    include: { facility: { select: { name: true } } },
  });
}

// ---------- Review ----------

export interface ReviewObservationInput {
  decision: string; // no-action | task | escalate
  attentionLevel?: string; // none | watch | escalated
  reviewNote?: string;
}

export async function reviewObservation(
  db: PrismaClient,
  ctx: SessionContext,
  observationId: string,
  input: ReviewObservationInput,
): Promise<void> {
  needReview(ctx);
  const obs = await loadObservation(db, ctx, observationId);
  if (obs.status === "closed") throw new Error("This observation is closed — reopen it before reviewing it again.");
  if (!(REVIEW_DECISIONS as readonly string[]).includes(input.decision)) {
    throw new Error("Choose what happens next: no action, create a follow-up task, or escalate.");
  }
  if (input.decision === "no-action" && !(input.reviewNote ?? "").trim()) {
    throw new Error("Say why no follow-up is needed — that reason is the record of the decision.");
  }
  const attentionLevel =
    input.attentionLevel && (ATTENTION_LEVELS as readonly string[]).includes(input.attentionLevel)
      ? input.attentionLevel
      : attentionLevelFor(obs.flags);
  const escalated = attentionLevel === "escalated" || input.decision === "escalate";
  const now = new Date();
  await withTransactionRetry(db, async (tx) => {
    await tx.ltcObservation.update({
      where: { id: observationId },
      data: {
        status: "reviewed",
        reviewedById: ctx.user.id,
        reviewedAt: now,
        reviewNote: (input.reviewNote ?? "").trim() || null,
        attentionLevel,
        escalated,
      },
    });
    // Version 1 = the observation as reviewed, so the original stays
    // readable if a later edit creates version 2+. Written once only.
    const existingVersions = await tx.ltcObservationVersion.count({
      where: { organizationId: obs.organizationId, observationId },
    });
    if (existingVersions === 0) {
      await tx.ltcObservationVersion.create({
        data: {
          organizationId: obs.organizationId,
          observationId,
          versionNo: 1,
          topics: obs.topics,
          flags: obs.flags,
          note: obs.note,
          editedById: ctx.user.id,
          editedAt: now,
          editReason: "Original as reviewed.",
        },
      });
    }
    await writeAuditEvent(tx, {
      organizationId: obs.organizationId,
      facilityId: obs.facilityId,
      actorId: ctx.user.id,
      action: "observation.review",
      entityType: "LtcObservation",
      entityId: observationId,
      before: { status: obs.status, attentionLevel: obs.attentionLevel },
      after: {
        status: "reviewed",
        decision: input.decision,
        attentionLevel,
        escalated,
        reviewNote: (input.reviewNote ?? "").trim() || null,
      },
    });
    // No-action advances the linked instance to its last actionable
    // step (the follow-up chain is vacuous), so the close gate can
    // pass — the Phase 3 follow-up auto-advance rule, applied here.
    await autoAdvanceForObservation(tx, ctx, observationId);
  });
}

// ---------- Edit (versioned after review) ----------

export interface UpdateObservationInput {
  topics?: string[];
  flags?: string[];
  note?: string;
  editReason?: string;
}

export async function updateObservation(
  db: PrismaClient,
  ctx: SessionContext,
  observationId: string,
  input: UpdateObservationInput,
): Promise<void> {
  const obs = await loadObservation(db, ctx, observationId);
  if (obs.status === "closed") throw new Error("This observation is closed — reopen it before editing it.");
  const isRecorder = obs.recordedById === ctx.user.id;
  const isManager = hasPermission(ctx.user.roles, "observations", "update");
  if (obs.status === "recorded" && !isRecorder && !isManager) {
    throw new PermissionDeniedError("observations.update", "Only the person who recorded this observation, a Facility Manager or an Organization Admin can edit it while it is unreviewed.");
  }
  if (obs.status === "reviewed" && !isManager) {
    throw new PermissionDeniedError("observations.update", "Only a Facility Manager or Organization Admin can edit a reviewed observation — the edit is kept as a new version.");
  }
  const topics = input.topics !== undefined ? input.topics.map((t) => t.trim()).filter(Boolean) : obs.topics;
  const flags = input.flags !== undefined ? input.flags.map((f) => f.trim()).filter(Boolean) : obs.flags;
  validateTopicsFlags(topics, flags);
  const note = input.note !== undefined ? input.note.trim() : obs.note;
  if (topics.length === 0 && !note) {
    throw new Error("An observation needs at least one topic or a note — say what was noticed.");
  }
  const editReason = (input.editReason ?? "").trim();
  if (obs.status === "reviewed" && !editReason) {
    throw new Error("Say why this reviewed observation is being changed — the reason is kept with the new version.");
  }
  // Reviewer-confirmed attention levels are sticky downwards: an
  // edit can raise the level (new flags) but never silently lower a
  // level a reviewer set.
  const levelRank = { none: 0, watch: 1, escalated: 2 } as const;
  const derived = attentionLevelFor(flags);
  const attentionLevel =
    levelRank[derived] >= levelRank[obs.attentionLevel as keyof typeof levelRank]
      ? derived
      : (obs.attentionLevel as "none" | "watch" | "escalated");
  const escalated = attentionLevel === "escalated";
  const now = new Date();
  await withTransactionRetry(db, async (tx) => {
    if (obs.status === "reviewed") {
      const maxVersion = await tx.ltcObservationVersion.aggregate({
        where: { organizationId: obs.organizationId, observationId },
        _max: { versionNo: true },
      });
      const nextNo = (maxVersion._max.versionNo ?? 0) + 1;
      // Version 1 is the original as reviewed (written at review
      // time); a first edit when no version exists writes it here
      // from the pre-edit snapshot, then the edit itself is version 2.
      if (nextNo === 1) {
        await tx.ltcObservationVersion.create({
          data: {
            organizationId: obs.organizationId,
            observationId,
            versionNo: 1,
            topics: obs.topics,
            flags: obs.flags,
            note: obs.note,
            editedById: obs.reviewedById,
            editedAt: obs.reviewedAt ?? now,
            editReason: "Original as reviewed.",
          },
        });
      }
      await tx.ltcObservationVersion.create({
        data: {
          organizationId: obs.organizationId,
          observationId,
          versionNo: nextNo === 1 ? 2 : nextNo,
          topics,
          flags,
          note,
          editedById: ctx.user.id,
          editedAt: now,
          editReason,
        },
      });
    }
    await tx.ltcObservation.update({
      where: { id: observationId },
      data: { topics, flags, note, attentionLevel, escalated },
    });
    await writeAuditEvent(tx, {
      organizationId: obs.organizationId,
      facilityId: obs.facilityId,
      actorId: ctx.user.id,
      action: "observation.update",
      entityType: "LtcObservation",
      entityId: observationId,
      before: { topics: obs.topics, flags: obs.flags, note: obs.note, attentionLevel: obs.attentionLevel },
      after: { topics, flags, note, attentionLevel, versioned: obs.status === "reviewed", editReason: editReason || null },
    });
    await autoAdvanceForObservation(tx, ctx, observationId);
  });
}

// ---------- Close / reopen ----------

export async function closeObservation(db: PrismaClient, ctx: SessionContext, observationId: string): Promise<void> {
  needUpdate(ctx);
  const obs = await loadObservation(db, ctx, observationId);
  if (obs.status === "closed") throw new Error("This observation is already closed.");
  if (obs.status === "recorded") {
    throw new Error("Review this observation first — a flagged observation cannot close unreviewed.");
  }
  const [tasks, instance] = await Promise.all([
    db.task.findMany({
      where: { organizationId: obs.organizationId, relatedEntityType: "observation", relatedEntityId: observationId },
      select: { status: true },
    }),
    obs.workflowInstanceId
      ? db.workflowInstance.findUnique({ where: { id: obs.workflowInstanceId }, include: { template: true } })
      : null,
  ]);
  const total = tasks.length;
  const done = tasks.filter((t) => t.status === "done").length;
  const open = total - done;
  // M1: the open count in this message is computed live (total - done).
  if (open > 0) {
    throw new Error(
      `Close is blocked — ${open} of ${total} follow-up ${total === 1 ? "task is" : "tasks are"} still open. Finish ${open === 1 ? "it" : "them"} first.`,
    );
  }
  if (instance && instance.status === "running") {
    const steps = templateSteps(instance.template.definition);
    const lastActionable = steps.length >= 2 ? steps[steps.length - 2].id : steps[steps.length - 1]?.id;
    if (instance.currentStep !== lastActionable) {
      throw new Error("Finish the workflow first — advance it to the last step, then close the observation.");
    }
  }
  const now = new Date();
  await withTransactionRetry(db, async (tx) => {
    await tx.ltcObservation.update({
      where: { id: observationId },
      data: { status: "closed", closedAt: now, closedById: ctx.user.id },
    });
    if (instance && instance.status === "running") {
      await tx.workflowInstance.update({
        where: { id: instance.id },
        data: {
          status: "completed",
          finishedAt: now,
          context: { ...((instance.context ?? {}) as object), observationClosed: true } as Prisma.InputJsonValue,
        },
      });
      await writeAuditEvent(tx, {
        organizationId: obs.organizationId,
        facilityId: obs.facilityId,
        actorId: ctx.user.id,
        action: "workflow.complete",
        entityType: "WorkflowInstance",
        entityId: instance.id,
        before: { step: instance.currentStep },
        after: { status: "completed", via: "observation.close" },
      });
    }
    await writeAuditEvent(tx, {
      organizationId: obs.organizationId,
      facilityId: obs.facilityId,
      actorId: ctx.user.id,
      action: "observation.close",
      entityType: "LtcObservation",
      entityId: observationId,
      before: { status: "reviewed" },
      after: { status: "closed", closedAt: now.toISOString() },
    });
  });
}

export async function reopenObservation(db: PrismaClient, ctx: SessionContext, observationId: string, reason: string): Promise<void> {
  needUpdate(ctx);
  const obs = await loadObservation(db, ctx, observationId);
  if (obs.status !== "closed") throw new Error("Only a closed observation can be reopened.");
  if (!reason.trim()) throw new Error("Say why this observation is reopened.");
  const now = new Date();
  await withTransactionRetry(db, async (tx) => {
    await tx.ltcObservation.update({
      where: { id: observationId },
      data: { status: "reviewed", closedAt: null, closedById: null },
    });
    // Reopen the linked instance if the close completed it;
    // otherwise start a fresh instance from the template.
    let instance = obs.workflowInstanceId
      ? await tx.workflowInstance.findUnique({ where: { id: obs.workflowInstanceId }, include: { template: true } })
      : null;
    let newInstanceId: string | null = null;
    if (instance && instance.status === "completed" && (instance.context as { observationClosed?: boolean } | null)?.observationClosed) {
      const steps = templateSteps(instance.template.definition);
      const lastActionable = steps.length >= 2 ? steps[steps.length - 2].id : steps[steps.length - 1]?.id;
      await tx.workflowInstance.update({
        where: { id: instance.id },
        data: {
          status: "running",
          currentStep: lastActionable ?? instance.currentStep,
          finishedAt: null,
          context: { ...((instance.context ?? {}) as object), observationClosed: false } as Prisma.InputJsonValue,
        },
      });
      await writeAuditEvent(tx, {
        organizationId: obs.organizationId,
        facilityId: obs.facilityId,
        actorId: ctx.user.id,
        action: "workflow.start",
        entityType: "WorkflowInstance",
        entityId: instance.id,
        after: { via: "observation.reopen", step: lastActionable ?? null },
      });
    } else if (!instance) {
      const template = await tx.workflowTemplate.findFirst({
        where: { organizationId: obs.organizationId, name: "Observation follow-up", active: true },
      });
      if (template) {
        const steps = templateSteps(template.definition);
        const created = await tx.workflowInstance.create({
          data: {
            organizationId: obs.organizationId,
            facilityId: obs.facilityId,
            templateId: template.id,
            status: "running",
            currentStep: steps[0]?.id ?? "recorded",
            context: { observationId: obs.id, source: "observation-reopen" } as Prisma.InputJsonValue,
            startedById: ctx.user.id,
          },
        });
        newInstanceId = created.id;
        await writeAuditEvent(tx, {
          organizationId: obs.organizationId,
          facilityId: obs.facilityId,
          actorId: ctx.user.id,
          action: "workflow.start",
          entityType: "WorkflowInstance",
          entityId: created.id,
          after: { template: template.name, step: steps[0]?.id ?? null, via: "observation.reopen" },
        });
      }
    }
    if (newInstanceId) {
      await tx.ltcObservation.update({ where: { id: observationId }, data: { workflowInstanceId: newInstanceId } });
    }
    await writeAuditEvent(tx, {
      organizationId: obs.organizationId,
      facilityId: obs.facilityId,
      actorId: ctx.user.id,
      action: "observation.reopen",
      entityType: "LtcObservation",
      entityId: observationId,
      before: { status: "closed" },
      after: { status: "reviewed", reason: reason.trim() },
    });
    await autoAdvanceForObservation(tx, ctx, observationId);
  });
}

// ---------- Review-overdue processing ----------

/**
 * Flagged observations past their review target: notify the facility
 * managers (pointer-only) once each, deduplicated by the
 * `observation.review-overdue` audit event — same pattern as the
 * Phase 3 SLA-breach dedup. Runs when a manager/admin views the LTC
 * list, since there is no background worker in the always-free build.
 */
export async function processReviewOverdue(
  db: PrismaClient,
  ctx: SessionContext,
  now: Date = new Date(),
): Promise<{ overdue: number; newlyNotified: number }> {
  if (!hasPermission(ctx.user.roles, "observations", "read")) return { overdue: 0, newlyNotified: 0 };
  const allowed = await facilityIdsFor(db, ctx);
  const open = await db.ltcObservation.findMany({
    where: { organizationId: ctx.user.organizationId, status: "recorded", facilityId: { in: allowed } },
  });
  const overdue = open.filter((o) => observationReviewState(o, now).overdue);
  let newlyNotified = 0;
  for (const o of overdue) {
    const already = await db.auditEvent.findFirst({
      where: { organizationId: o.organizationId, entityType: "LtcObservation", entityId: o.id, action: "observation.review-overdue" },
      select: { id: true },
    });
    if (already) continue;
    await withTransactionRetry(db, async (tx) => {
      await writeAuditEvent(tx, {
        organizationId: o.organizationId,
        facilityId: o.facilityId,
        actorId: ctx.user.id,
        action: "observation.review-overdue",
        entityType: "LtcObservation",
        entityId: o.id,
        after: { overdueByMs: observationReviewState(o, now).overdueByMs },
      });
      await notifyManagers(
        tx,
        o.organizationId,
        ctx.user.id,
        o.facilityId,
        "An observation is overdue for review. Open LTC Operations to see it.",
        `/app/ltc/observations/${o.id}`,
        o.id,
      );
    });
    newlyNotified += 1;
  }
  return { overdue: overdue.length, newlyNotified };
}

// ---------- Operational reporting (derived only) ----------

export interface LtcReportFigures {
  period: string;
  from: Date | null;
  to: Date | null;
  recorded: number;
  reviewed: number;
  awaitingReviewNow: number;
  escalatedOpenNow: number;
  tasksDone: number;
  tasksOpen: number;
  pctFlaggedOnTime: number | null;
  handoversSigned: number;
  handoversUnsignedNow: number;
  residentsNeedingAttentionNow: number;
  byFacility: {
    facilityId: string;
    facilityName: string;
    recorded: number;
    reviewed: number;
    awaitingReviewNow: number;
    escalatedOpenNow: number;
    handoversSigned: number;
    handoversUnsignedNow: number;
  }[];
}

/** All §2.5 figures, derived on read from observation / task / handover rows. */
export async function ltcReportFigures(
  db: PrismaClient,
  ctx: SessionContext,
  period: string,
  now: Date = new Date(),
): Promise<LtcReportFigures> {
  if (!hasPermission(ctx.user.roles, "observations", "read")) {
    throw new PermissionDeniedError("observations.read", "Your role does not allow reading observations.");
  }
  const allowed = await facilityIdsFor(db, ctx);
  const range = periodRange(period, now);
  const inRange = (d: Date | null) => !!d && (!range || (d >= range.from && d <= range.to));
  const observations = await db.ltcObservation.findMany({
    where: { organizationId: ctx.user.organizationId, facilityId: { in: allowed } },
    include: { facility: true },
  });
  const ids = observations.map((o) => o.id);
  const tasks = ids.length
    ? await db.task.findMany({
        where: { organizationId: ctx.user.organizationId, relatedEntityType: "observation", relatedEntityId: { in: ids } },
        select: { relatedEntityId: true, status: true },
      })
    : [];
  const handovers = await db.ltcShiftHandover.findMany({
    where: { organizationId: ctx.user.organizationId, facilityId: { in: allowed } },
    include: { facility: true },
  });
  // Unsigned now: shift boundaries in the last 7 days with no signed
  // handover (a boundary with no compiled handover counts as
  // unsigned — derived from the shift calendar, spec §2.5).
  const boundaries = await shiftBoundaries(db, ctx, 7, now);
  const signedKeys = new Set(
    handovers.filter((h) => h.status === "signed").map((h) => `${h.facilityId}|${h.shiftDate.toISOString().slice(0, 10)}|${h.outgoingShift}`),
  );
  const unsignedBoundaries = boundaries.filter(
    (b) => allowed.includes(b.facilityId) && !signedKeys.has(`${b.facilityId}|${b.shiftDate.toISOString().slice(0, 10)}|${b.outgoingShift}`),
  );
  const flaggedReviewedInPeriod = observations.filter(
    (o) => o.flags.length > 0 && o.reviewedAt && inRange(o.reviewedAt),
  );
  const onTime = flaggedReviewedInPeriod.filter(
    (o) => o.reviewedAt! <= reviewTargetFor(o.flags, o.recordedAt),
  ).length;
  const residentsNeedingAttention = new Set(
    observations
      .filter((o) => o.status !== "closed" && (o.attentionLevel === "watch" || o.attentionLevel === "escalated"))
      .map((o) => o.residentReferenceId),
  );
  const byFacilityMap = new Map<string, LtcReportFigures["byFacility"][number]>();
  const facilityName = (id: string) =>
    observations.find((o) => o.facilityId === id)?.facility?.name ??
    handovers.find((h) => h.facilityId === id)?.facility?.name ??
    "—";
  for (const facilityId of allowed) {
    byFacilityMap.set(facilityId, {
      facilityId,
      facilityName: facilityName(facilityId),
      recorded: 0,
      reviewed: 0,
      awaitingReviewNow: 0,
      escalatedOpenNow: 0,
      handoversSigned: 0,
      handoversUnsignedNow: 0,
    });
  }
  for (const o of observations) {
    const cur = byFacilityMap.get(o.facilityId)!;
    if (inRange(o.recordedAt)) cur.recorded += 1;
    if (inRange(o.reviewedAt)) cur.reviewed += 1;
    if (o.status === "recorded" && o.flags.length > 0) cur.awaitingReviewNow += 1;
    if (o.escalated && o.status !== "closed") cur.escalatedOpenNow += 1;
  }
  for (const h of handovers) {
    const cur = byFacilityMap.get(h.facilityId);
    if (!cur) continue;
    if (h.status === "signed" && inRange(h.incomingSignedAt)) cur.handoversSigned += 1;
  }
  for (const b of unsignedBoundaries) {
    const cur = byFacilityMap.get(b.facilityId);
    if (cur) cur.handoversUnsignedNow += 1;
  }
  return {
    period,
    from: range?.from ?? null,
    to: range?.to ?? null,
    recorded: observations.filter((o) => inRange(o.recordedAt)).length,
    reviewed: observations.filter((o) => inRange(o.reviewedAt)).length,
    awaitingReviewNow: observations.filter((o) => o.status === "recorded" && o.flags.length > 0).length,
    escalatedOpenNow: observations.filter((o) => o.escalated && o.status !== "closed").length,
    tasksDone: tasks.filter((t) => t.status === "done").length,
    tasksOpen: tasks.filter((t) => t.status !== "done").length,
    pctFlaggedOnTime:
      flaggedReviewedInPeriod.length > 0 ? Math.round((onTime / flaggedReviewedInPeriod.length) * 100) : null,
    handoversSigned: handovers.filter((h) => h.status === "signed" && inRange(h.incomingSignedAt)).length,
    handoversUnsignedNow: unsignedBoundaries.length,
    residentsNeedingAttentionNow: residentsNeedingAttention.size,
    byFacility: [...byFacilityMap.values()].sort((a, b) => a.facilityName.localeCompare(b.facilityName)),
  };
}
