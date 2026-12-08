// Unified inbox — Phase 2. The inbox is an AGGREGATION over existing
// records, not a new table: CommunicationEvent items, open tasks
// needing attention, documents awaiting review, AI jobs needing
// review, unread notifications. Clinic items first (Phase 0 approval
// order), then shared, then LTC. Facility scoping applies: a manager
// sees only their facilities' items (org-wide NULL-facility rows are
// in scope, as in taskScope). Visibility: roles with tasks.read or
// documents.read.
import type { PrismaClient } from "@prisma/client";
import type { SessionContext } from "../auth";
import { formatCalendarDate } from "../dates";
import { facilityIdsFor, taskScope } from "../access";
import { hasPermission } from "../permissions";
import { listReferrals, slaLabel } from "./referrals";
import { listObservations } from "./observations";
import { listHandovers } from "./handovers";
import { listFailedSyncJobs } from "./integrations";
import { listVoiceCallsNeedingReview } from "./voice";

export type InboxKind = "communication" | "task" | "document" | "ai-job" | "notification" | "referral" | "observation" | "handover" | "sync" | "voice";
export type InboxModule = "clinic" | "ltc" | "all";

export interface InboxItem {
  id: string;
  kind: InboxKind;
  module: "clinic" | "ltc" | "shared";
  title: string;
  summary: string;
  facilityName: string;
  at: Date;
  status: string;
  href: string;
  sourceId: string;
  sourceType: string;
  facilityId: string | null;
  /** The document an AI-review item is about (null for other kinds). */
  documentId?: string | null;
}

/** What a follow-up task links back to, for an inbox item. A task
 *  links to its source task, a document to the document, a message to
 *  the communication event, an AI-review item to its document; a
 *  notification is a pointer with no record of its own, so it links
 *  to nothing. Pure — unit-tested in tests/fix-round.test.ts. */
export function relatedLinkForInboxItem(item: Pick<InboxItem, "sourceType" | "sourceId" | "documentId">): {
  type: string;
  id: string;
} | null {
  if (item.sourceType === "document") return { type: "document", id: item.sourceId };
  if (item.sourceType === "communication") return { type: "communication", id: item.sourceId };
  if (item.sourceType === "task") return { type: "task", id: item.sourceId };
  if (item.sourceType === "ai-job" && item.documentId) return { type: "document", id: item.documentId };
  if (item.sourceType === "referral") return { type: "referral", id: item.sourceId };
  if (item.sourceType === "observation") return { type: "observation", id: item.sourceId };
  if (item.sourceType === "handover") return { type: "handover", id: item.sourceId };
  if (item.sourceType === "sync-job") return { type: "sync-job", id: item.sourceId };
  if (item.sourceType === "voice-call") return { type: "voice-call", id: item.sourceId };
  return null;
}

function moduleOfFacilityKind(kind: string | null | undefined): "clinic" | "ltc" | "shared" {
  if (kind === "clinic") return "clinic";
  if (kind === "ltc") return "ltc";
  return "shared";
}

export function canViewInbox(ctx: SessionContext): boolean {
  return hasPermission(ctx.user.roles, "tasks", "read") || hasPermission(ctx.user.roles, "documents", "read");
}

export async function getInboxItems(
  db: PrismaClient,
  ctx: SessionContext,
  opts: { module?: InboxModule; kind?: string; q?: string } = {},
): Promise<InboxItem[]> {
  const allowed = await facilityIdsFor(db, ctx);
  const orgId = ctx.user.organizationId;
  const moduleFilter = opts.module ?? "all";
  const kindFilter = opts.kind ?? "";
  const q = (opts.q ?? "").trim().toLowerCase();
  const facilityWhere = { organizationId: orgId, OR: [{ facilityId: { in: allowed } }, { facilityId: null }] };

  const [comms, tasks, docs, aiJobs, notifications] = await Promise.all([
    db.communicationEvent.findMany({
      where: facilityWhere,
      orderBy: { at: "desc" },
      take: 50,
      include: { facility: true },
    }),
    db.task.findMany({
      where: { ...taskScope(ctx, allowed), status: { not: "done" } },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { facility: true },
    }),
    db.document.findMany({
      where: { ...facilityWhere, status: { in: ["received", "classified", "extracted"] } },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { facility: true, aiJobs: { select: { status: true } } },
    }),
    db.aiProcessingJob.findMany({
      where: { ...facilityWhere, status: "needs-review" },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { facility: true, document: { select: { title: true } } },
    }),
    db.notification.findMany({
      where: { organizationId: orgId, userId: ctx.user.id, read: false },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
  ]);

  // Phase 3 (6th kind): open referrals that need action in the
  // viewer's facilities — no task assigned yet, or any stage SLA
  // breached. Referrals that need no action never appear here.
  const referrals = hasPermission(ctx.user.roles, "referrals", "read")
    ? (await listReferrals(db, ctx, { status: "open" })).filter((r) => r.tasksTotal === 0 || r.sla.overdue)
    : [];

  // Phase 4 (7th + 8th kinds): observations needing action in the
  // viewer's facilities — flagged and unreviewed, or fall-flagged,
  // or with a linked task overdue — and compiled handovers awaiting
  // acknowledgement/signature. Items that need no action never
  // appear here.
  const now = new Date();
  const observations = hasPermission(ctx.user.roles, "observations", "read")
    ? await listObservations(db, ctx, {})
    : [];
  const obsWithOpenTasks = observations.filter((o) => o.status !== "closed" && o.tasksTotal > o.tasksDone);
  let obsOverdueIds = new Set<string>();
  if (obsWithOpenTasks.length > 0) {
    const openTasks = await db.task.findMany({
      where: {
        organizationId: orgId,
        relatedEntityType: "observation",
        relatedEntityId: { in: obsWithOpenTasks.map((o) => o.id) },
        status: { not: "done" },
        dueAt: { lt: now },
      },
      select: { relatedEntityId: true },
    });
    obsOverdueIds = new Set(openTasks.map((t) => t.relatedEntityId!));
  }
  const observationItems = observations.filter((o) => {
    if (o.status === "recorded" && o.flags.length > 0) return true; // flagged + unreviewed
    if (o.status !== "closed" && o.flags.includes("Fall")) return true; // fall-flagged, still open
    if (obsOverdueIds.has(o.id)) return true; // a linked task is overdue
    return false;
  });
  const handovers = hasPermission(ctx.user.roles, "handovers", "read")
    ? (await listHandovers(db, ctx, { status: "compiled" })).filter((h) => !h.derived && h.id)
    : [];

  // Phase 5 (9th kind): failed / partial sync jobs with no successful
  // retry — derived from live job state, not a stored row. A job
  // retried to success stops appearing. Successful jobs never appear.
  const failedSyncs = hasPermission(ctx.user.roles, "integrations", "read")
    ? await listFailedSyncJobs(db, ctx)
    : [];

  // Phase 5 (10th kind): voice calls with an unreviewed draft —
  // the review queue. Calls with no draft (e.g. consent refused)
  // never appear.
  const voiceNeedingReview = hasPermission(ctx.user.roles, "voice", "read")
    ? await listVoiceCallsNeedingReview(db, ctx)
    : [];

  const items: InboxItem[] = [];
  for (const c of comms) {
    items.push({
      id: `comm-${c.id}`,
      kind: "communication",
      module: moduleOfFacilityKind(c.facility?.kind),
      title: c.subject ?? `${c.kind} — no subject`,
      summary: c.summary ?? `${c.kind} · ${c.direction}`,
      facilityName: c.facility?.name ?? "Organisation",
      at: c.at,
      status: "Needs attention",
      href: "/app/inbox",
      sourceId: c.id,
      sourceType: "communication",
      facilityId: c.facilityId,
    });
  }
  for (const t of tasks) {
    items.push({
      id: `task-${t.id}`,
      kind: "task",
      module: moduleOfFacilityKind(t.module === "clinic" ? "clinic" : t.module === "ltc" ? "ltc" : t.facility?.kind),
      title: t.title,
      summary: `Task · ${t.priority} priority${t.dueAt ? ` · due ${formatCalendarDate(t.dueAt)}` : ""}`,
      facilityName: t.facility?.name ?? "Organisation",
      at: t.createdAt,
      status: t.status === "open" ? "Open" : "In progress",
      href: `/app/tasks/${t.id}`,
      sourceId: t.id,
      sourceType: "task",
      facilityId: t.facilityId,
    });
  }
  for (const d of docs) {
    const needsReview = d.aiJobs.some((j) => j.status === "needs-review");
    items.push({
      id: `doc-${d.id}`,
      kind: "document",
      module: moduleOfFacilityKind(d.facility?.kind),
      title: d.title,
      summary: `Document · ${d.classification ?? "not classified yet"} · ${d.status}`,
      facilityName: d.facility?.name ?? "Organisation",
      at: d.createdAt,
      status: needsReview ? "Needs review" : "Waiting for review",
      href: `/app/documents/${d.id}`,
      sourceId: d.id,
      sourceType: "document",
      facilityId: d.facilityId,
    });
  }
  for (const j of aiJobs) {
    items.push({
      id: `ai-${j.id}`,
      kind: "ai-job",
      module: moduleOfFacilityKind(j.facility?.kind),
      title: `AI review needed — ${j.document?.title ?? "a document"}`,
      summary: `${j.kind} job · confidence below the review threshold · processed locally`,
      facilityName: j.facility?.name ?? "Organisation",
      at: j.createdAt,
      status: "Needs review",
      href: j.documentId ? `/app/documents/${j.documentId}` : "/app/documents",
      sourceId: j.id,
      sourceType: "ai-job",
      facilityId: j.facilityId,
      documentId: j.documentId,
    });
  }
  for (const n of notifications) {
    items.push({
      id: `notif-${n.id}`,
      kind: "notification",
      module: "shared",
      title: n.text,
      summary: "Notification · in-app only",
      facilityName: "Organisation",
      at: n.createdAt,
      status: "Unread",
      href: n.targetScreen ?? "/app/notifications",
      sourceId: n.id,
      sourceType: "notification",
      facilityId: null,
    });
  }
  for (const r of referrals) {
    const needsTask = r.tasksTotal === 0;
    items.push({
      id: `ref-${r.id}`,
      kind: "referral",
      module: "clinic",
      title: `Referral ${r.referenceNo} — ${r.referredTo}`,
      summary: `${needsTask ? "No follow-up task assigned yet" : "SLA breached"} · waiting ${r.sla.waitingDays} ${r.sla.waitingDays === 1 ? "day" : "days"} · ${slaLabel(r.sla)}`,
      facilityName: r.facilityName,
      at: r.referralDate,
      status: r.sla.overdue ? "Overdue" : "Needs a task",
      href: `/app/clinics/referrals/${r.id}`,
      sourceId: r.id,
      sourceType: "referral",
      facilityId: r.facilityId,
    });
  }
  for (const o of observationItems) {
    const fall = o.flags.includes("Fall");
    const overdueTask = obsOverdueIds.has(o.id);
    items.push({
      id: `obs-${o.id}`,
      kind: "observation",
      module: "ltc",
      title: `Observation — ${o.residentName}${o.roomLabel ? ` (${o.roomLabel})` : ""}`,
      summary: `${fall ? "Fall flag · " : ""}${o.flags.length > 0 ? `Flags: ${o.flags.join(", ")} · ` : ""}${o.status === "recorded" ? "Waiting for review" : overdueTask ? "A linked task is overdue" : "Needs attention"} · recorded ${formatCalendarDate(o.recordedAt)}`,
      facilityName: o.facilityName,
      at: o.recordedAt,
      status: o.review.overdue ? "Overdue review" : fall ? "Fall flag" : "Needs review",
      href: `/app/ltc/observations/${o.id}`,
      sourceId: o.id,
      sourceType: "observation",
      facilityId: o.facilityId,
    });
  }
  for (const h of handovers) {
    items.push({
      id: `hov-${h.id}`,
      kind: "handover",
      module: "ltc",
      title: `Handover — ${h.facilityName} · ${h.outgoingShift} → ${h.incomingShift}`,
      summary: `Compiled, ${h.acknowledgedCount} of 5 items acknowledged · ${h.escalationsCount} ${h.escalationsCount === 1 ? "escalation" : "escalations"} · ${h.carriedTasksCount} carried-over ${h.carriedTasksCount === 1 ? "task" : "tasks"}`,
      facilityName: h.facilityName,
      at: h.boundaryAt,
      status: "Waiting for signature",
      href: `/app/ltc/handovers/${h.id}`,
      sourceId: h.id!,
      sourceType: "handover",
      facilityId: h.facilityId,
    });
  }
  for (const { job, applied } of failedSyncs) {
    items.push({
      id: `sync-${job.id}`,
      kind: "sync",
      module: moduleOfFacilityKind(job.connection.facility?.kind),
      title: `Sync failed — ${job.connection.externalSystem.name}`,
      summary: `${job.errorSummary ?? "The sync did not finish."} · ${applied} of ${job.recordsProcessed} records applied`,
      facilityName: job.connection.facility?.name ?? "Organisation",
      at: job.startedAt ?? job.createdAt,
      status: "Needs action",
      href: `/app/integrations/${job.connectionId}/jobs/${job.id}`,
      sourceId: job.id,
      sourceType: "sync-job",
      facilityId: job.connection.facilityId,
    });
  }
  for (const v of voiceNeedingReview) {
    items.push({
      id: `voice-${v.id}`,
      kind: "voice",
      module: moduleOfFacilityKind(v.facilityKind),
      title: `Voice call needs review — ${v.callerName ?? v.callerNumber ?? "unknown caller"}`,
      summary: `Simulated ${v.direction} call · ${v.agentName} · waiting for a Facility Manager or Organization Admin to review the draft`,
      facilityName: v.facilityName,
      at: v.startedAt,
      status: "Needs review",
      href: `/app/voice/calls/${v.id}`,
      sourceId: v.id,
      sourceType: "voice-call",
      facilityId: v.facilityId,
    });
  }

  const moduleRank = (m: string) => (m === "clinic" ? 0 : m === "shared" ? 1 : 2);
  return items
    .filter((i) => (moduleFilter === "all" ? true : i.module === moduleFilter || i.module === "shared"))
    .filter((i) => (kindFilter ? i.kind === kindFilter : true))
    .filter((i) => (q ? `${i.title} ${i.summary} ${i.facilityName}`.toLowerCase().includes(q) : true))
    .sort((a, b) => moduleRank(a.module) - moduleRank(b.module) || b.at.getTime() - a.at.getTime());
}
