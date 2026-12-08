// New task — the create form lives on its own page (ADO pattern:
// the Tasks list has no always-visible form; "+ New task" links here).
// Create itself is unchanged: createTaskAction revalidates /app/tasks
// and redirects there after a successful create.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { createTaskAction } from "@/lib/actions";
import { TaskForm } from "../task-form";
import { listAssigneesForFacility } from "@/lib/services/assignees";

export const dynamic = "force-dynamic";

export default async function NewTaskPage({
  searchParams,
}: {
  searchParams?: Promise<{ relatedEntityType?: string; relatedEntityId?: string; title?: string }>;
}) {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "tasks", "create")) {
    return (
      <EmptyState
        title="You cannot create tasks"
        body="Your role does not allow creating tasks. Ask your Organization Admin if you need access."
      />
    );
  }
  const db = getDb();
  const allowed = await facilityIdsFor(db, ctx);
  const params = (await searchParams) ?? {};
  // Follow-up prefill: ?relatedEntityType=document|task|workflow|
  // communication|referral|observation&relatedEntityId=<id>. The linked record
  // must exist in this organisation and (for facility records) be in
  // scope — anything else is ignored and the form renders unlinked.
  let initial: { title: string; facilityId: string; module?: string; relatedEntityType: string; relatedEntityId: string; relatedLabel: string } | undefined;
  const linkType = params.relatedEntityType ?? "";
  const linkId = (params.relatedEntityId ?? "").trim();
  if (["document", "task", "workflow", "communication", "referral", "observation"].includes(linkType) && linkId) {
    const orgId = ctx.user.organizationId;
    let found: { title: string; facilityId: string | null; label: string } | null = null;
    if (linkType === "document") {
      const d = await db.document.findFirst({ where: { id: linkId, organizationId: orgId }, select: { title: true, facilityId: true } });
      if (d) found = { title: d.title, facilityId: d.facilityId, label: `Document — ${d.title}` };
    } else if (linkType === "referral") {
      const r = await db.clinicReferral.findFirst({
        where: { id: linkId, organizationId: orgId },
        select: { referenceNo: true, facilityId: true, patientReference: { select: { displayName: true } } },
      });
      if (r && allowed.includes(r.facilityId)) {
        found = { title: r.referenceNo, facilityId: r.facilityId, label: `Referral ${r.referenceNo} — ${r.patientReference.displayName}` };
      }
    } else if (linkType === "observation") {
      // D-1 (Dec 7 fix round): the observation-detail "Create
      // follow-up task" link was silently unlinked — "observation"
      // was missing from the allowlist above, so the form rendered
      // with no facility, no "Linked to:", unscoped assignees, and
      // the created task came out module='shared' with no link.
      // Resolve it the way the referral branch does (facility +
      // resident label, facility-scope check) with module "ltc".
      const o = await db.ltcObservation.findFirst({
        where: { id: linkId, organizationId: orgId },
        select: { facilityId: true, residentReference: { select: { displayName: true } } },
      });
      if (o && allowed.includes(o.facilityId)) {
        found = { title: `Observation — ${o.residentReference.displayName}`, facilityId: o.facilityId, label: `Observation — ${o.residentReference.displayName}` };
      }
    } else if (linkType === "task") {
      const t = await db.task.findFirst({ where: { id: linkId, organizationId: orgId }, select: { title: true, facilityId: true } });
      if (t && (!t.facilityId || allowed.includes(t.facilityId))) found = { title: t.title, facilityId: t.facilityId, label: `Task — ${t.title}` };
    } else if (linkType === "workflow") {
      const w = await db.workflowInstance.findFirst({ where: { id: linkId, organizationId: orgId }, select: { facilityId: true, template: { select: { name: true } } } });
      if (w) found = { title: w.template.name, facilityId: w.facilityId, label: `Workflow — ${w.template.name}` };
    } else {
      const c = await db.communicationEvent.findFirst({ where: { id: linkId, organizationId: orgId }, select: { subject: true, facilityId: true } });
      if (c) found = { title: c.subject ?? "Inbox message", facilityId: c.facilityId, label: `Inbox message — ${c.subject ?? "no subject"}` };
    }
    if (found) {
      initial = {
        title: (params.title ?? "").trim() || `Follow up: ${found.title}`,
        facilityId: found.facilityId ?? "",
        module: linkType === "referral" ? "clinic" : linkType === "observation" ? "ltc" : undefined,
        relatedEntityType: linkType,
        relatedEntityId: linkId,
        relatedLabel: found.label,
      };
    }
  }
  const [facilities, people] = await Promise.all([
    db.facility.findMany({
      where: { organizationId: ctx.user.organizationId, id: { in: allowed } },
      orderBy: { name: "asc" },
    }),
    // Phase 2 (D8 fix): assignees carry their facility access so the
    // form only offers people who can work at the chosen facility.
    listAssigneesForFacility(db, ctx.user.organizationId, null),
  ]);

  return (
    <div>
      <PageHeader
        title="New task"
        sub="Give it a title, a home, and someone to do it."
        action={<Link href="/app/tasks" className="text-sm font-semibold text-accent">← All tasks</Link>}
      />
      <Card className="max-w-2xl p-4">
        <TaskForm
          action={createTaskAction}
          facilities={facilities.map((f) => ({ id: f.id, name: f.name }))}
          people={people}
          initial={initial}
        />
      </Card>
    </div>
  );
}
