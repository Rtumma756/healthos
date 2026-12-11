// HealthOS clinic referral service — Phase 3.
// A ClinicReferral is ADMIN coordination of a referral letter, never a
// clinical record: fields are copied from a human-verified document,
// urgency/reason are admin data from the letter, and HealthOS never
// diagnoses, prescribes, triages, or changes a clinical record.
//
// Lifecycle (spec PHASE3-CLINIC-SPEC.md §2.1):
//   create  — Manager/Admin only, from a document whose classification
//             is `referral` AND whose status is `verified`/`filed`,
//             with every extracted field verified by a human first
//             (Phase 2 < 0.70 rule). One record per document.
//   follow-up — any role with referrals.read + tasks.create at the
//             facility; type + non-empty note; "Appointment booked"
//             also records a ClinicAppointmentReference.
//   complete — Manager/Admin only; ALL linked tasks done AND >= 1
//             follow-up recorded; completes the linked workflow
//             instance (refused unless it is on its last step).
//   cancel / reopen — Manager/Admin only, reason required, audited.
// SLA state is DERIVED on read (never stored): targetDate =
// referralDate + 14 days (routine) / + 2 days (urgent); overdue =
// open AND now past targetDate. Reporting figures are derived too.
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTransactionRetry } from "../db";
import type { SessionContext } from "../auth";
import { hasPermission, PermissionDeniedError } from "../permissions";
import { facilityIdsFor, requireFacilityAccess, requireOrgAccess } from "../access";
import { writeAuditEvent } from "../audit";
import { createNotification, notifyManagers } from "./notifications";
import { autoAdvanceForReferral, templateSteps } from "./workflows";
import { assertNoConflicts, DEFAULT_DURATION_MINUTES } from "./appointments";
import type { ExtractedField } from "../ai/local-engine";

type Db = PrismaClient | Prisma.TransactionClient;

export const REFERRAL_STATUSES = ["open", "completed", "cancelled"] as const;
export const REFERRAL_URGENCIES = ["routine", "urgent"] as const;

/** Fixed follow-up types (design pack screen 03). */
export const FOLLOW_UP_TYPES = [
  "Called the specialist's office",
  "Called the patient / family",
  "Sent records",
  "Received a reply",
  "Appointment booked",
] as const;

export const URGENT_SLA_DAYS = 2;
export const ROUTINE_SLA_DAYS = 14;

// ---------- Pure SLA math (unit-tested, no DB) ----------

/** A calendar date stored as UTC midnight of the chosen day. */
export function utcMidnight(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function addDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * 24 * 60 * 60 * 1000);
}

/** Whole days from a (earlier) to b (later); negative when b is before a. */
export function wholeDaysBetween(a: Date, b: Date): number {
  return Math.floor((utcMidnight(b).getTime() - utcMidnight(a).getTime()) / (24 * 60 * 60 * 1000));
}

/** Target date for a referral: referralDate + 14 days (routine) / + 2 days (urgent). */
export function targetDateFor(urgency: string, referralDate: Date): Date {
  const days = urgency === "urgent" ? URGENT_SLA_DAYS : ROUTINE_SLA_DAYS;
  return addDays(utcMidnight(referralDate), days);
}

export interface SlaState {
  waitingDays: number;
  targetDate: Date;
  overdue: boolean;
  overdueByDays: number;
  /** For a completed referral: completedAt <= targetDate. Null while open. */
  withinSla: boolean | null;
}

export function referralSlaState(
  referral: { referralDate: Date; targetDate: Date; status: string; completedAt: Date | null },
  now: Date = new Date(),
): SlaState {
  const waitingDays = Math.max(0, wholeDaysBetween(referral.referralDate, now));
  const overdueByDays = wholeDaysBetween(referral.targetDate, now);
  const overdue = referral.status === "open" && overdueByDays > 0;
  const withinSla =
    referral.status === "completed" && referral.completedAt
      ? wholeDaysBetween(referral.completedAt, referral.targetDate) >= 0
      : null;
  return { waitingDays, targetDate: referral.targetDate, overdue, overdueByDays: Math.max(0, overdueByDays), withinSla };
}

/** "Due Dec 16" / "Overdue by 2 days" — the list/detail SLA line. */
export function slaLabel(state: SlaState, now: Date = new Date()): string {
  if (state.overdue) return `Overdue by ${state.overdueByDays} ${state.overdueByDays === 1 ? "day" : "days"}`;
  const dueIn = wholeDaysBetween(now, state.targetDate);
  const due = state.targetDate.toLocaleDateString("en-CA", { timeZone: "UTC", month: "short", day: "numeric" });
  if (dueIn === 0) return "Due today";
  if (dueIn === 1) return "Due tomorrow";
  return `Due ${due}`;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Parse a referral-letter date ("Dec 5, 2026", "2026-12-05", "12/05/2026") to UTC midnight. */
export function parseReferralDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value.trim());
  if (Number.isNaN(d.getTime())) return null;
  return utcMidnight(d);
}

// ---------- Access helpers ----------

function need(ctx: SessionContext, action: string): void {
  if (!hasPermission(ctx.user.roles, "referrals", action)) {
    throw new PermissionDeniedError(
      `referrals.${action}`,
      "Only a Facility Manager or Organization Admin can do this.",
    );
  }
}

async function checkReferralAccess(
  db: Db,
  ctx: SessionContext,
  referral: { organizationId: string; facilityId: string },
): Promise<void> {
  requireOrgAccess(ctx, referral.organizationId);
  if (ctx.user.roles.includes("Organization Admin")) return;
  const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
  requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), referral.facilityId);
}

async function loadReferral(db: Db, ctx: SessionContext, referralId: string) {
  const referral = await db.clinicReferral.findUnique({
    where: { id: referralId },
    include: { patientReference: true },
  });
  if (!referral) throw new Error("Referral not found.");
  await checkReferralAccess(db, ctx, referral);
  return referral;
}

/** The verified extraction fields of a document (empty when none extracted). */
async function verifiedExtractionFields(
  db: Db,
  documentId: string,
): Promise<{ fields: ExtractedField[]; classification: string | null }> {
  const extraction = await db.aiProcessingJob.findFirst({
    where: { documentId, kind: "extraction" },
    include: { results: true },
    orderBy: { createdAt: "desc" },
  });
  const fields = (((extraction?.results[0]?.output ?? {}) as { fields?: ExtractedField[] }).fields ?? []);
  const classificationJob = await db.aiProcessingJob.findFirst({
    where: { documentId, kind: "classification" },
    include: { results: true },
    orderBy: { createdAt: "desc" },
  });
  const classification = ((classificationJob?.results[0]?.output ?? {}) as { classification?: string }).classification ?? null;
  return { fields, classification };
}

function fieldValue(fields: ExtractedField[], key: string): string | null {
  return fields.find((f) => f.key === key)?.correctedValue ?? fields.find((f) => f.key === key)?.value ?? null;
}

async function nextReferenceNo(db: Db, organizationId: string): Promise<string> {
  const year = new Date().getUTCFullYear();
  const count = await db.clinicReferral.count({ where: { organizationId, referenceNo: { startsWith: `REF-${year}-` } } });
  return `REF-${year}-${String(count + 1).padStart(4, "0")}`;
}

// ---------- Create ----------

export interface CreateReferralInput {
  documentId: string;
  referredTo?: string;
  referringPhysician?: string;
  reason?: string;
  urgency?: string;
  referralDate?: string; // "Dec 5, 2026" / ISO — date-only
  referenceNo?: string;
  patientName?: string;
  patientAgeYears?: number | null;
}

export async function createReferralFromDocument(
  db: PrismaClient,
  ctx: SessionContext,
  input: CreateReferralInput,
): Promise<{ id: string; referenceNo: string }> {
  need(ctx, "create");
  const doc = await db.document.findUnique({ where: { id: input.documentId } });
  if (!doc) throw new Error("Document not found.");
  requireOrgAccess(ctx, doc.organizationId);
  if (!doc.facilityId) throw new Error("This document is not attached to a clinic — a referral belongs to one clinic.");
  const facilityId = doc.facilityId;
  if (ctx.user.roles.includes("Organization Admin") === false) {
    const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
    requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), doc.facilityId);
  }
  if (doc.status !== "verified" && doc.status !== "filed") {
    // Checked before classification: a thin letter that scored below
    // the 0.70 threshold has no confident classification yet — the
    // refusal must name the missing human-review step, not claim the
    // letter is not a referral.
    throw new Error(
      "Verify every extracted field first — a Facility Manager or Organization Admin can do this — before creating the referral record.",
    );
  }
  if (doc.classification !== "referral") {
    throw new Error("This document is not a referral letter — a referral record can only be created from a referral letter.");
  }
  const existing = await db.clinicReferral.findUnique({ where: { documentId: doc.id } });
  if (existing) {
    throw new Error(`A referral record already exists for this document (${existing.referenceNo}).`);
  }
  const { fields } = await verifiedExtractionFields(db, doc.id);
  const unverified = fields.filter((f) => !f.verified);
  if (unverified.length > 0) {
    throw new Error(
      `This document still needs human review — verify every extracted field first (${unverified.length} still unverified).`,
    );
  }
  const urgency = input.urgency === "urgent" || input.urgency === "routine" ? input.urgency : "routine";
  const referralDate =
    parseReferralDate(input.referralDate) ??
    parseReferralDate(fieldValue(fields, "date")) ??
    utcMidnight(doc.createdAt);
  const referenceNo = (input.referenceNo ?? fieldValue(fields, "reference") ?? "").trim() || (await nextReferenceNo(db, doc.organizationId));
  const patientName = (input.patientName ?? fieldValue(fields, "patient") ?? "").trim();
  if (!patientName) throw new Error("The referral needs a patient name — take it from the verified letter.");
  const referredTo = (input.referredTo ?? fieldValue(fields, "referredTo") ?? fieldValue(fields, "physician") ?? "").trim();
  if (!referredTo) throw new Error("The referral needs a referred-to specialist — take it from the verified letter.");
  const referringPhysician = (input.referringPhysician ?? fieldValue(fields, "physician") ?? "").trim() || "Not stated in the letter";
  const reason = (input.reason ?? "").trim() || "See the referral letter";
  const targetDate = targetDateFor(urgency, referralDate);

  const created = await withTransactionRetry(db, async (tx) => {
    // One row per patient per organisation (matched by name — a
    // reference, not a chart; no date of birth is ever stored).
    let patient = await tx.clinicPatientReference.findFirst({
      where: { organizationId: doc.organizationId, displayName: patientName },
    });
    if (!patient) {
      patient = await tx.clinicPatientReference.create({
        data: {
          organizationId: doc.organizationId,
          facilityId: facilityId,
          displayName: patientName,
          ageYears: input.patientAgeYears ?? null,
          provenance: { source: "referral-letter", documentId: doc.id } as Prisma.InputJsonValue,
        },
      });
    }
    let referral;
    try {
      referral = await tx.clinicReferral.create({
        data: {
          organizationId: doc.organizationId,
          facilityId: facilityId,
          referenceNo,
          patientReferenceId: patient.id,
          documentId: doc.id,
          referredTo,
          referringPhysician,
          reason,
          urgency,
          referralDate,
          targetDate,
          status: "open",
          stageEnteredAt: new Date(),
          createdById: ctx.user.id,
        },
      });
    } catch (e) {
      if (e instanceof Error && (e as { code?: string }).code === "P2002") {
        throw new Error(`That reference number (${referenceNo}) is already used in this organisation — use a different one.`);
      }
      throw e;
    }
    // Link the running "Referral intake" instance for this document.
    const instances = await tx.workflowInstance.findMany({
      where: { organizationId: doc.organizationId, status: "running" },
      select: { id: true, context: true },
    });
    const linked = instances.find((i) => (i.context as { documentId?: string } | null)?.documentId === doc.id);
    if (linked) {
      await tx.workflowInstance.update({
        where: { id: linked.id },
        data: { context: { ...((linked.context ?? {}) as object), referralId: referral.id } as Prisma.InputJsonValue },
      });
      await tx.clinicReferral.update({
        where: { id: referral.id },
        data: { workflowInstanceId: linked.id },
      });
      // D-1 fix: advance the linked instance as far as the
      // already-satisfied conditions allow (a verified letter carries
      // it from `classified` to `reviewed`). Without this, an instance
      // that never saw the confirm event would sit at `classified`
      // until a follow-up or task event — and no event could move it
      // past `reviewed` at all before the D-1 guard.
      await autoAdvanceForReferral(tx, ctx, referral.id);
    }
    await writeAuditEvent(tx, {
      organizationId: doc.organizationId,
      facilityId: facilityId,
      actorId: ctx.user.id,
      action: "referral.create",
      entityType: "ClinicReferral",
      entityId: referral.id,
      after: { referenceNo, referredTo, urgency, targetDate: targetDate.toISOString(), documentId: doc.id },
    });
    // Pointer-only: never a patient name or reference number in the text.
    await notifyManagers(
      tx,
      doc.organizationId,
      ctx.user.id,
      doc.facilityId,
      "A referral needs a task assigned. Open Clinic Operations to see it.",
      `/app/clinics/referrals/${referral.id}`,
      referral.id,
    );
    return referral;
  });
  return { id: created.id, referenceNo: created.referenceNo };
}

// ---------- Read (list + detail) ----------

export interface ReferralListFilters {
  q?: string;
  status?: string; // all | open | completed | cancelled
  sla?: string; // all | on-track | overdue
  facilityId?: string;
  period?: string; // all | week | month
  hasFollowUps?: boolean;
}

export function periodRange(period: string, now: Date = new Date()): { from: Date; to: Date } | null {
  if (period === "week") {
    const from = utcMidnight(addDays(now, -6));
    return { from, to: now };
  }
  if (period === "month") {
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    return { from, to: now };
  }
  return null;
}

export interface ReferralListRow {
  id: string;
  referenceNo: string;
  status: string;
  urgency: string;
  referredTo: string;
  referringPhysician: string;
  reason: string;
  referralDate: Date;
  targetDate: Date;
  stageEnteredAt: Date;
  completedAt: Date | null;
  cancelledAt: Date | null;
  facilityId: string;
  facilityName: string;
  patientName: string;
  patientAgeYears: number | null;
  tasksTotal: number;
  tasksDone: number;
  followUps: number;
  workflowStep: string | null;
  sla: SlaState;
}

/** Facility-scoped referral list, SLA derived per row. No-role users see nothing. */
export async function listReferrals(
  db: PrismaClient,
  ctx: SessionContext,
  filters: ReferralListFilters = {},
  now: Date = new Date(),
): Promise<ReferralListRow[]> {
  if (!hasPermission(ctx.user.roles, "referrals", "read")) return [];
  const allowed = await facilityIdsFor(db, ctx);
  const status = ["open", "completed", "cancelled"].includes(filters.status ?? "") ? filters.status! : "";
  const range = periodRange(filters.period ?? "all", now);
  const where: Prisma.ClinicReferralWhereInput = {
    organizationId: ctx.user.organizationId,
    facilityId: { in: allowed },
    ...(status ? { status } : {}),
    ...(filters.facilityId && allowed.includes(filters.facilityId) ? { facilityId: filters.facilityId } : {}),
    ...(range
      ? status === "completed"
        ? { completedAt: { gte: range.from, lte: range.to } }
        : status === "cancelled"
          ? { cancelledAt: { gte: range.from, lte: range.to } }
          : { createdAt: { gte: range.from, lte: range.to } }
      : {}),
  };
  const referrals = await db.clinicReferral.findMany({
    where,
    orderBy: [{ status: "asc" }, { referralDate: "desc" }],
    include: { patientReference: true, facility: true, workflowInstance: { select: { currentStep: true } } },
  });
  const ids = referrals.map((r) => r.id);
  const [tasks, followUps] = await Promise.all([
    ids.length
      ? db.task.findMany({
          where: { organizationId: ctx.user.organizationId, relatedEntityType: "referral", relatedEntityId: { in: ids } },
          select: { relatedEntityId: true, status: true },
        })
      : [],
    ids.length
      ? db.referralFollowUp.findMany({
          where: { organizationId: ctx.user.organizationId, referralId: { in: ids } },
          select: { referralId: true, at: true },
        })
      : [],
  ]);
  const tasksByReferral = new Map<string, { total: number; done: number }>();
  for (const t of tasks) {
    const key = t.relatedEntityId!;
    const cur = tasksByReferral.get(key) ?? { total: 0, done: 0 };
    cur.total += 1;
    if (t.status === "done") cur.done += 1;
    tasksByReferral.set(key, cur);
  }
  const followUpsByReferral = new Map<string, number>();
  for (const f of followUps) {
    if (filters.hasFollowUps && range && (f.at < range.from || f.at > range.to)) continue;
    followUpsByReferral.set(f.referralId, (followUpsByReferral.get(f.referralId) ?? 0) + 1);
  }
  const q = (filters.q ?? "").trim().toLowerCase();
  const rows: ReferralListRow[] = referrals.map((r) => {
    const taskCounts = tasksByReferral.get(r.id) ?? { total: 0, done: 0 };
    const sla = referralSlaState(r, now);
    return {
      id: r.id,
      referenceNo: r.referenceNo,
      status: r.status,
      urgency: r.urgency,
      referredTo: r.referredTo,
      referringPhysician: r.referringPhysician,
      reason: r.reason,
      referralDate: r.referralDate,
      targetDate: r.targetDate,
      stageEnteredAt: r.stageEnteredAt,
      completedAt: r.completedAt,
      cancelledAt: r.cancelledAt,
      facilityId: r.facilityId,
      facilityName: r.facility?.name ?? "—",
      patientName: r.patientReference.displayName,
      patientAgeYears: r.patientReference.ageYears,
      tasksTotal: taskCounts.total,
      tasksDone: taskCounts.done,
      followUps: followUpsByReferral.get(r.id) ?? 0,
      workflowStep: r.workflowInstance?.currentStep ?? null,
      sla,
    };
  });
  return rows
    .filter((r) => (filters.hasFollowUps ? r.followUps > 0 : true))
    .filter((r) => (filters.sla === "overdue" ? r.sla.overdue : filters.sla === "on-track" ? !r.sla.overdue && r.status === "open" : true))
    .filter((r) =>
      q
        ? `${r.patientName} ${r.referenceNo} ${r.referredTo} ${r.reason} ${r.referringPhysician}`.toLowerCase().includes(q)
        : true,
    );
}

export async function getReferralDetail(db: PrismaClient, ctx: SessionContext, referralId: string, now: Date = new Date()) {
  if (!hasPermission(ctx.user.roles, "referrals", "read")) {
    throw new PermissionDeniedError("referrals.read", "Your role does not allow reading referrals.");
  }
  const referral = await loadReferral(db, ctx, referralId);
  const [tasks, followUps, appointments, linkedWorkflow] = await Promise.all([
    db.task.findMany({
      where: { organizationId: ctx.user.organizationId, relatedEntityType: "referral", relatedEntityId: referralId },
      orderBy: { createdAt: "asc" },
      include: { assignee: { select: { id: true, name: true } } },
    }),
    db.referralFollowUp.findMany({
      where: { organizationId: ctx.user.organizationId, referralId },
      orderBy: { at: "desc" },
      include: { recordedBy: { select: { id: true, name: true } } },
    }),
    db.clinicAppointmentReference.findMany({
      where: { organizationId: ctx.user.organizationId, referralId },
      orderBy: { scheduledAt: "asc" },
      include: { createdBy: { select: { id: true, name: true } } },
    }),
    referral.workflowInstanceId
      ? db.workflowInstance.findUnique({ where: { id: referral.workflowInstanceId }, include: { template: true } })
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
  return {
    referral,
    patient: referral.patientReference,
    tasks,
    taskEvents,
    followUps,
    appointments,
    workflow: linkedWorkflow,
    tasksTotal,
    tasksDone,
    openTasks: tasksTotal - tasksDone,
    sla: referralSlaState(referral, now),
    canManage: hasPermission(ctx.user.roles, "referrals", "create"),
    canRecordFollowUp:
      hasPermission(ctx.user.roles, "referrals", "read") && hasPermission(ctx.user.roles, "tasks", "create"),
  };
}

// ---------- Update ----------

export async function updateReferral(
  db: PrismaClient,
  ctx: SessionContext,
  referralId: string,
  input: { referredTo?: string; referringPhysician?: string; reason?: string; urgency?: string; referralDate?: string; targetDate?: string },
): Promise<void> {
  need(ctx, "update");
  const referral = await loadReferral(db, ctx, referralId);
  if (referral.status !== "open") throw new Error("Only an open referral can be edited — reopen it first if it needs changes.");
  const patch: Prisma.ClinicReferralUpdateInput = {};
  if (input.referredTo?.trim()) patch.referredTo = input.referredTo.trim();
  if (input.referringPhysician?.trim()) patch.referringPhysician = input.referringPhysician.trim();
  if (input.reason?.trim()) patch.reason = input.reason.trim();
  if (input.urgency === "routine" || input.urgency === "urgent") patch.urgency = input.urgency;
  const newReferralDate = parseReferralDate(input.referralDate);
  if (newReferralDate) patch.referralDate = newReferralDate;
  const newTargetDate = parseReferralDate(input.targetDate);
  if (newTargetDate) {
    patch.targetDate = newTargetDate;
  } else if (patch.urgency || newReferralDate) {
    // Urgency or referral date changed without an explicit target:
    // re-derive the target from the (new) urgency + date.
    patch.targetDate = targetDateFor(
      (patch.urgency as string | undefined) ?? referral.urgency,
      (patch.referralDate as Date | undefined) ?? referral.referralDate,
    );
  }
  if (Object.keys(patch).length === 0) throw new Error("Nothing to change.");
  const before = {
    referredTo: referral.referredTo,
    referringPhysician: referral.referringPhysician,
    reason: referral.reason,
    urgency: referral.urgency,
    referralDate: referral.referralDate.toISOString(),
    targetDate: referral.targetDate.toISOString(),
  };
  await withTransactionRetry(db, async (tx) => {
    await tx.clinicReferral.update({ where: { id: referralId }, data: patch });
    await writeAuditEvent(tx, {
      organizationId: referral.organizationId,
      facilityId: referral.facilityId,
      actorId: ctx.user.id,
      action: "referral.update",
      entityType: "ClinicReferral",
      entityId: referralId,
      before: before as unknown as Prisma.InputJsonValue,
      after: {
        ...before,
        ...(patch.referredTo ? { referredTo: patch.referredTo } : {}),
        ...(patch.referringPhysician ? { referringPhysician: patch.referringPhysician } : {}),
        ...(patch.reason ? { reason: patch.reason } : {}),
        ...(patch.urgency ? { urgency: patch.urgency } : {}),
        ...(patch.referralDate ? { referralDate: (patch.referralDate as Date).toISOString() } : {}),
        ...(patch.targetDate ? { targetDate: (patch.targetDate as Date).toISOString() } : {}),
      } as unknown as Prisma.InputJsonValue,
    });
  });
}

// ---------- Follow-up ----------

export interface RecordFollowUpInput {
  type: string;
  note: string;
  appointment?: { specialistName: string; scheduledAt: Date; location?: string; locationId?: string | null; durationMinutes?: number };
}

export async function recordFollowUp(
  db: PrismaClient,
  ctx: SessionContext,
  referralId: string,
  input: RecordFollowUpInput,
): Promise<{ id: string; appointmentId?: string }> {
  if (!hasPermission(ctx.user.roles, "referrals", "read") || !hasPermission(ctx.user.roles, "tasks", "create")) {
    throw new PermissionDeniedError(
      "referral.followup",
      "Recording a follow-up needs referrals.read and tasks.create — Reception, Clinician, Care Staff, Facility Manager and Organization Admin can do this.",
    );
  }
  const referral = await loadReferral(db, ctx, referralId);
  if (referral.status !== "open") throw new Error("This referral is closed — reopen it before recording a follow-up.");
  if (!FOLLOW_UP_TYPES.includes(input.type as (typeof FOLLOW_UP_TYPES)[number])) {
    throw new Error("Choose a follow-up type from the list.");
  }
  const note = input.note.trim();
  if (!note) throw new Error("Write a short note about the follow-up.");
  let appointment: { specialistName: string; scheduledAt: Date; location?: string; locationId?: string | null; durationMinutes?: number } | null = null;
  if (input.type === "Appointment booked") {
    if (!input.appointment?.specialistName?.trim() || !input.appointment?.scheduledAt || Number.isNaN(input.appointment.scheduledAt.getTime())) {
      throw new Error("An appointment booking needs the specialist's name and the date and time of the slot.");
    }
    appointment = input.appointment;
    // Booking-diary rule (Dec 10, 2026 reversal): a slot recorded
    // here is a booking too — the same specialist / room / patient
    // conflicts block it, with the same plain-words message.
    await assertNoConflicts(db, referral.organizationId, {
      specialistName: appointment.specialistName.trim(),
      scheduledAt: appointment.scheduledAt,
      durationMinutes: appointment.durationMinutes ?? DEFAULT_DURATION_MINUTES,
      locationId: appointment.locationId ?? null,
      patientReferenceId: referral.patientReferenceId,
    });
  }
  const created = await withTransactionRetry(db, async (tx) => {
    const followUp = await tx.referralFollowUp.create({
      data: {
        organizationId: referral.organizationId,
        referralId: referral.id,
        type: input.type,
        note,
        recordedById: ctx.user.id,
      },
    });
    let appointmentId: string | undefined;
    if (appointment) {
      const appt = await tx.clinicAppointmentReference.create({
        data: {
          organizationId: referral.organizationId,
          referralId: referral.id,
          specialistName: appointment.specialistName.trim(),
          scheduledAt: appointment.scheduledAt,
          durationMinutes: appointment.durationMinutes ?? DEFAULT_DURATION_MINUTES,
          locationId: appointment.locationId ?? null,
          location: appointment.location?.trim() || null,
          status: "booked",
          createdById: ctx.user.id,
        },
      });
      appointmentId = appt.id;
    }
    await writeAuditEvent(tx, {
      organizationId: referral.organizationId,
      facilityId: referral.facilityId,
      actorId: ctx.user.id,
      action: "referral.followup",
      entityType: "ClinicReferral",
      entityId: referral.id,
      after: { followUpId: followUp.id, type: input.type, appointmentId: appointmentId ?? null },
    });
    // A follow-up advances the linked workflow one step toward its
    // last step — it never jumps straight there. From `reviewed` it
    // needs a task to reach `task-assigned`; from `task-assigned` a
    // recorded follow-up reaches `follow-up-done`. The final hop
    // after the task is done comes from the task-completion event
    // (see transitionTask), so the close gate can pass with no
    // manual workflow advances.
    await autoAdvanceForReferral(tx, ctx, referral.id);
    return { id: followUp.id, appointmentId };
  });
  return created;
}

// ---------- Complete / cancel / reopen ----------

export async function completeReferral(db: PrismaClient, ctx: SessionContext, referralId: string): Promise<void> {
  need(ctx, "update");
  const referral = await loadReferral(db, ctx, referralId);
  if (referral.status !== "open") throw new Error("This referral is not open — it cannot be completed.");
  const [tasks, followUpCount, instance] = await Promise.all([
    db.task.findMany({
      where: { organizationId: referral.organizationId, relatedEntityType: "referral", relatedEntityId: referralId },
      select: { status: true },
    }),
    db.referralFollowUp.count({ where: { organizationId: referral.organizationId, referralId } }),
    referral.workflowInstanceId
      ? db.workflowInstance.findUnique({ where: { id: referral.workflowInstanceId }, include: { template: true } })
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
  if (followUpCount === 0) {
    throw new Error("Close is blocked — record at least one follow-up first.");
  }
  if (instance && instance.status === "running") {
    const steps = templateSteps(instance.template.definition);
    if (steps.length > 0 && instance.currentStep !== steps[steps.length - 1].id) {
      throw new Error("Finish the workflow first — advance it to the last step, then close the referral.");
    }
  }
  const now = new Date();
  await withTransactionRetry(db, async (tx) => {
    await tx.clinicReferral.update({
      where: { id: referralId },
      data: { status: "completed", completedAt: now, completedById: ctx.user.id, stageEnteredAt: now },
    });
    if (instance && instance.status === "running") {
      await tx.workflowInstance.update({
        where: { id: instance.id },
        data: {
          status: "completed",
          finishedAt: now,
          context: { ...((instance.context ?? {}) as object), referralClosed: true } as Prisma.InputJsonValue,
        },
      });
      await writeAuditEvent(tx, {
        organizationId: referral.organizationId,
        facilityId: referral.facilityId,
        actorId: ctx.user.id,
        action: "workflow.complete",
        entityType: "WorkflowInstance",
        entityId: instance.id,
        before: { step: instance.currentStep },
        after: { status: "completed", via: "referral.complete" },
      });
    }
    await writeAuditEvent(tx, {
      organizationId: referral.organizationId,
      facilityId: referral.facilityId,
      actorId: ctx.user.id,
      action: "referral.complete",
      entityType: "ClinicReferral",
      entityId: referralId,
      before: { status: "open" },
      after: { status: "completed", completedAt: now.toISOString() },
    });
    // Pointer-only: notify the workflow starter (never the patient).
    if (instance?.startedById && instance.startedById !== ctx.user.id) {
      await createNotification(tx, referral.organizationId, ctx.user.id, {
        userId: instance.startedById,
        kind: "info",
        text: "A referral was completed. Open Clinic Operations to see it.",
        targetScreen: `/app/clinics/referrals/${referralId}`,
        targetEntityId: referralId,
      });
    }
  });
}

export async function cancelReferral(db: PrismaClient, ctx: SessionContext, referralId: string, reason: string): Promise<void> {
  need(ctx, "update");
  const referral = await loadReferral(db, ctx, referralId);
  if (referral.status !== "open") throw new Error("Only an open referral can be cancelled.");
  if (!reason.trim()) throw new Error("Say why this referral is cancelled.");
  const now = new Date();
  await withTransactionRetry(db, async (tx) => {
    await tx.clinicReferral.update({
      where: { id: referralId },
      data: { status: "cancelled", cancelledAt: now, cancelReason: reason.trim() },
    });
    if (referral.workflowInstanceId) {
      const inst = await tx.workflowInstance.findUnique({ where: { id: referral.workflowInstanceId } });
      if (inst && inst.status === "running") {
        await tx.workflowInstance.update({
          where: { id: inst.id },
          data: {
            status: "cancelled",
            finishedAt: now,
            context: { ...((inst.context ?? {}) as object), cancelReason: reason.trim() } as Prisma.InputJsonValue,
          },
        });
        await writeAuditEvent(tx, {
          organizationId: referral.organizationId,
          facilityId: referral.facilityId,
          actorId: ctx.user.id,
          action: "workflow.cancel",
          entityType: "WorkflowInstance",
          entityId: inst.id,
          before: { step: inst.currentStep },
          after: { status: "cancelled", reason: reason.trim(), via: "referral.cancel" },
        });
      }
    }
    await writeAuditEvent(tx, {
      organizationId: referral.organizationId,
      facilityId: referral.facilityId,
      actorId: ctx.user.id,
      action: "referral.cancel",
      entityType: "ClinicReferral",
      entityId: referralId,
      before: { status: "open" },
      after: { status: "cancelled", reason: reason.trim() },
    });
    if (referral.workflowInstanceId) {
      const inst = await tx.workflowInstance.findUnique({ where: { id: referral.workflowInstanceId }, select: { startedById: true } });
      if (inst?.startedById && inst.startedById !== ctx.user.id) {
        await createNotification(tx, referral.organizationId, ctx.user.id, {
          userId: inst.startedById,
          kind: "info",
          text: "A referral was cancelled. Open Clinic Operations to see it.",
          targetScreen: `/app/clinics/referrals/${referralId}`,
          targetEntityId: referralId,
        });
      }
    }
  });
}

export async function reopenReferral(db: PrismaClient, ctx: SessionContext, referralId: string, reason: string): Promise<void> {
  need(ctx, "update");
  const referral = await loadReferral(db, ctx, referralId);
  if (referral.status !== "completed" && referral.status !== "cancelled") {
    throw new Error("Only a completed or cancelled referral can be reopened.");
  }
  if (!reason.trim()) throw new Error("Say why this referral is reopened.");
  const now = new Date();
  await withTransactionRetry(db, async (tx) => {
    await tx.clinicReferral.update({
      where: { id: referralId },
      data: {
        status: "open",
        completedAt: null,
        completedById: null,
        cancelledAt: null,
        cancelReason: null,
        stageEnteredAt: now,
      },
    });
    // Reopen the linked instance if it was completed by this
    // referral's close; otherwise start a fresh instance from the
    // "Referral intake" template.
    let instance = referral.workflowInstanceId
      ? await tx.workflowInstance.findUnique({ where: { id: referral.workflowInstanceId }, include: { template: true } })
      : null;
    let newInstanceId: string | null = null;
    if (instance && instance.status === "completed" && (instance.context as { referralClosed?: boolean } | null)?.referralClosed) {
      const steps = templateSteps(instance.template.definition);
      await tx.workflowInstance.update({
        where: { id: instance.id },
        data: {
          status: "running",
          currentStep: steps.length > 0 ? steps[steps.length - 1].id : instance.currentStep,
          finishedAt: null,
          context: { ...((instance.context ?? {}) as object), referralClosed: false } as Prisma.InputJsonValue,
        },
      });
      await writeAuditEvent(tx, {
        organizationId: referral.organizationId,
        facilityId: referral.facilityId,
        actorId: ctx.user.id,
        action: "workflow.start",
        entityType: "WorkflowInstance",
        entityId: instance.id,
        after: { via: "referral.reopen", step: steps.length > 0 ? steps[steps.length - 1].id : null },
      });
    } else {
      const template = await tx.workflowTemplate.findFirst({
        where: { organizationId: referral.organizationId, name: "Referral intake", active: true },
      });
      if (template) {
        const steps = templateSteps(template.definition);
        const created = await tx.workflowInstance.create({
          data: {
            organizationId: referral.organizationId,
            facilityId: referral.facilityId,
            templateId: template.id,
            status: "running",
            currentStep: steps[0]?.id ?? null,
            context: { documentId: referral.documentId, referralId: referral.id, source: "referral-reopen" } as Prisma.InputJsonValue,
            startedById: ctx.user.id,
          },
        });
        newInstanceId = created.id;
        await writeAuditEvent(tx, {
          organizationId: referral.organizationId,
          facilityId: referral.facilityId,
          actorId: ctx.user.id,
          action: "workflow.start",
          entityType: "WorkflowInstance",
          entityId: created.id,
          after: { template: template.name, step: steps[0]?.id ?? null, via: "referral.reopen" },
        });
      }
    }
    if (newInstanceId) {
      await tx.clinicReferral.update({ where: { id: referralId }, data: { workflowInstanceId: newInstanceId } });
    }
    await writeAuditEvent(tx, {
      organizationId: referral.organizationId,
      facilityId: referral.facilityId,
      actorId: ctx.user.id,
      action: "referral.reopen",
      entityType: "ClinicReferral",
      entityId: referralId,
      before: { status: referral.status },
      after: { status: "open", reason: reason.trim() },
    });
  });
}

// ---------- SLA breach processing ----------

/**
 * Find open referrals past their target date and, once each, notify
 * the facility managers (pointer-only) and escalate their open linked
 * tasks through the existing escalation path. Deduplicated by the
 * `referral.sla-breach` audit event, so repeated runs notify once.
 * Called when the clinic list is viewed by a manager/admin (there is
 * no background worker in the always-free build).
 */
export async function processSlaBreaches(
  db: PrismaClient,
  ctx: SessionContext,
  now: Date = new Date(),
): Promise<{ breached: number; newlyNotified: number }> {
  if (!hasPermission(ctx.user.roles, "referrals", "read")) return { breached: 0, newlyNotified: 0 };
  const allowed = await facilityIdsFor(db, ctx);
  const open = await db.clinicReferral.findMany({
    where: { organizationId: ctx.user.organizationId, status: "open", facilityId: { in: allowed } },
  });
  const breached = open.filter((r) => referralSlaState(r, now).overdue);
  let newlyNotified = 0;
  for (const r of breached) {
    const already = await db.auditEvent.findFirst({
      where: { organizationId: r.organizationId, entityType: "ClinicReferral", entityId: r.id, action: "referral.sla-breach" },
      select: { id: true },
    });
    if (already) continue;
    await withTransactionRetry(db, async (tx) => {
      const tasks = await tx.task.findMany({
        where: { organizationId: r.organizationId, relatedEntityType: "referral", relatedEntityId: r.id, status: { not: "done" } },
      });
      for (const t of tasks) {
        if (t.escalated) continue;
        await tx.task.update({ where: { id: t.id }, data: { escalated: true } });
        await tx.taskEvent.create({
          data: { taskId: t.id, organizationId: r.organizationId, actorId: ctx.user.id, type: "escalated", detail: "Escalated — the referral is overdue." },
        });
        await writeAuditEvent(tx, {
          organizationId: r.organizationId,
          facilityId: r.facilityId,
          actorId: ctx.user.id,
          action: "task.escalated",
          entityType: "Task",
          entityId: t.id,
          before: { status: t.status },
          after: { status: t.status, escalated: true },
        });
      }
      await writeAuditEvent(tx, {
        organizationId: r.organizationId,
        facilityId: r.facilityId,
        actorId: ctx.user.id,
        action: "referral.sla-breach",
        entityType: "ClinicReferral",
        entityId: r.id,
        after: { referenceNo: r.referenceNo, overdueByDays: referralSlaState(r, now).overdueByDays },
      });
      await notifyManagers(
        tx,
        r.organizationId,
        ctx.user.id,
        r.facilityId,
        "A referral is overdue. Open Clinic Operations to see it.",
        `/app/clinics/referrals/${r.id}`,
        r.id,
      );
    });
    newlyNotified += 1;
  }
  return { breached: breached.length, newlyNotified };
}

// ---------- Operational reporting (derived only) ----------

export interface ClinicReportFigures {
  period: string;
  from: Date | null;
  to: Date | null;
  received: number;
  completed: number;
  cancelled: number;
  openNow: number;
  overdueNow: number;
  pctWithinSla: number | null;
  medianDays: number | null;
  followUps: number;
  tasksDone: number;
  tasksOpen: number;
  byFacility: {
    facilityId: string;
    facilityName: string;
    received: number;
    completed: number;
    cancelled: number;
    openNow: number;
    overdueNow: number;
  }[];
  followUpRows: {
    id: string;
    referralId: string;
    referenceNo: string;
    type: string;
    note: string;
    recordedByName: string;
    at: Date;
  }[];
}

/** All §2.3 figures, derived on read from referral/task/follow-up rows. */
export async function clinicReportFigures(
  db: PrismaClient,
  ctx: SessionContext,
  period: string,
  now: Date = new Date(),
): Promise<ClinicReportFigures> {
  if (!hasPermission(ctx.user.roles, "referrals", "read")) {
    throw new PermissionDeniedError("referrals.read", "Your role does not allow reading referrals.");
  }
  const allowed = await facilityIdsFor(db, ctx);
  const range = periodRange(period, now);
  const inRange = (d: Date | null) => !!d && (!range || (d >= range.from && d <= range.to));
  const referrals = await db.clinicReferral.findMany({
    where: { organizationId: ctx.user.organizationId, facilityId: { in: allowed } },
    include: { facility: true },
  });
  const ids = referrals.map((r) => r.id);
  const [tasks, followUps] = await Promise.all([
    ids.length
      ? db.task.findMany({
          where: { organizationId: ctx.user.organizationId, relatedEntityType: "referral", relatedEntityId: { in: ids } },
          select: { relatedEntityId: true, status: true },
        })
      : [],
    ids.length
      ? db.referralFollowUp.findMany({
          where: { organizationId: ctx.user.organizationId, referralId: { in: ids } },
          orderBy: { at: "desc" },
          include: { recordedBy: { select: { name: true } }, referral: { select: { referenceNo: true } } },
        })
      : [],
  ]);
  const completedInPeriod = referrals.filter((r) => inRange(r.completedAt));
  const withinSla = completedInPeriod.filter(
    (r) => r.completedAt && wholeDaysBetween(r.completedAt, r.targetDate) >= 0,
  ).length;
  const durations = completedInPeriod
    .filter((r) => r.completedAt)
    .map((r) => wholeDaysBetween(r.referralDate, r.completedAt!));
  const followUpsInPeriod = followUps.filter((f) => inRange(f.at));
  const byFacilityMap = new Map<string, ClinicReportFigures["byFacility"][number]>();
  for (const r of referrals) {
    const key = r.facilityId;
    const cur = byFacilityMap.get(key) ?? {
      facilityId: key,
      facilityName: r.facility?.name ?? "—",
      received: 0,
      completed: 0,
      cancelled: 0,
      openNow: 0,
      overdueNow: 0,
    };
    if (inRange(r.createdAt)) cur.received += 1;
    if (inRange(r.completedAt)) cur.completed += 1;
    if (inRange(r.cancelledAt)) cur.cancelled += 1;
    if (r.status === "open") cur.openNow += 1;
    if (referralSlaState(r, now).overdue) cur.overdueNow += 1;
    byFacilityMap.set(key, cur);
  }
  return {
    period,
    from: range?.from ?? null,
    to: range?.to ?? null,
    received: referrals.filter((r) => inRange(r.createdAt)).length,
    completed: completedInPeriod.length,
    cancelled: referrals.filter((r) => inRange(r.cancelledAt)).length,
    openNow: referrals.filter((r) => r.status === "open").length,
    overdueNow: referrals.filter((r) => referralSlaState(r, now).overdue).length,
    pctWithinSla: completedInPeriod.length > 0 ? Math.round((withinSla / completedInPeriod.length) * 100) : null,
    medianDays: median(durations),
    followUps: followUpsInPeriod.length,
    tasksDone: tasks.filter((t) => t.status === "done").length,
    tasksOpen: tasks.filter((t) => t.status !== "done").length,
    byFacility: [...byFacilityMap.values()].sort((a, b) => a.facilityName.localeCompare(b.facilityName)),
    followUpRows: followUpsInPeriod.map((f) => ({
      id: f.id,
      referralId: f.referralId,
      referenceNo: f.referral.referenceNo,
      type: f.type,
      note: f.note,
      recordedByName: f.recordedBy?.name ?? "Unknown",
      at: f.at,
    })),
  };
}
