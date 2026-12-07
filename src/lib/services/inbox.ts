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

export type InboxKind = "communication" | "task" | "document" | "ai-job" | "notification" | "referral";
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

  const moduleRank = (m: string) => (m === "clinic" ? 0 : m === "shared" ? 1 : 2);
  return items
    .filter((i) => (moduleFilter === "all" ? true : i.module === moduleFilter || i.module === "shared"))
    .filter((i) => (kindFilter ? i.kind === kindFilter : true))
    .filter((i) => (q ? `${i.title} ${i.summary} ${i.facilityName}`.toLowerCase().includes(q) : true))
    .sort((a, b) => moduleRank(a.module) - moduleRank(b.module) || b.at.getTime() - a.at.getTime());
}
