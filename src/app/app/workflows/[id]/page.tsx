// Workflow instance detail — P6. Current step, the step list with
// the current one marked, linked document / task, step history from
// audit events, and the advance / complete / cancel actions.
// Details in the right-side rail (ADO pattern).
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor, requireFacilityAccess, requireOrgAccess } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill, Timeline } from "@/components/design-system";
import { taskPill } from "@/components/task-pill";
import { PersonCell } from "@/components/avatar";
import { ActionForm } from "@/components/action-form";
import { formatDateTime } from "@/lib/dates";
import { advanceWorkflowAction, cancelWorkflowAction, completeWorkflowAction } from "@/lib/actions";
import { getEntityAuditEvents } from "@/lib/services/audit-history";
import { stepLabel, templateSteps } from "@/lib/services/workflows";

export const dynamic = "force-dynamic";

export default async function WorkflowDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireSession();
  const db = getDb();
  const { id } = await params;
  const inst = await db.workflowInstance.findUnique({
    where: { id },
    include: { template: true, facility: true, startedBy: true },
  });
  if (!inst) notFound();
  try {
    requireOrgAccess(ctx, inst.organizationId);
    const allowed = await facilityIdsFor(db, ctx);
    requireFacilityAccess(ctx, allowed, inst.facilityId);
  } catch {
    return <EmptyState title="You cannot view this workflow" body="This workflow belongs to another organisation or a facility you do not have access to." />;
  }
  const steps = templateSteps(inst.template.definition);
  const idx = steps.findIndex((s) => s.id === inst.currentStep);
  const isLast = idx === steps.length - 1;
  const context = (inst.context ?? {}) as { documentId?: string; taskId?: string; cancelReason?: string; source?: string };
  const linkedDoc = context.documentId
    ? await db.document.findUnique({ where: { id: context.documentId }, select: { id: true, title: true, status: true } })
    : null;
  const linkedTasks = await db.task.findMany({
    where: {
      organizationId: inst.organizationId,
      OR: [
        { relatedEntityType: "workflow", relatedEntityId: inst.id },
        ...(context.documentId ? [{ relatedEntityType: "document", relatedEntityId: context.documentId }] : []),
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 5,
    include: { assignee: true },
  });
  const history = await getEntityAuditEvents(db, ctx, "WorkflowInstance", inst.id);
  const canUpdate = hasPermission(ctx.user.roles, "workflows", "update");
  const running = inst.status === "running";

  return (
    <div>
      <PageHeader
        title={inst.template.name}
        sub={`${inst.template.module === "clinic" ? "Clinic Operations" : inst.template.module === "ltc" ? "LTC Operations" : "Shared"} · started ${formatDateTime(inst.startedAt)} by ${inst.startedBy?.name ?? "unknown"}`}
        action={<Link href="/app/workflows" className="text-sm font-semibold text-accent">← All workflows</Link>}
      />

      <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill variant={inst.status === "completed" ? "success" : inst.status === "cancelled" ? "neutral" : "info"}>
                {inst.status === "running" ? "Running" : inst.status === "completed" ? "Completed" : inst.status === "cancelled" ? "Cancelled" : inst.status}
              </StatusPill>
              <span className="text-sm text-ink-2">
                Step {idx >= 0 ? idx + 1 : "?"} of {steps.length}: <b>{inst.currentStep ? stepLabel(inst.currentStep) : "—"}</b>
              </span>
            </div>
            <ol className="mt-4 space-y-2">
              {steps.map((s, i) => (
                <li key={s.id} className="flex items-center gap-3 text-sm">
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                      i < idx ? "bg-good text-white" : i === idx ? "bg-accent text-white" : "border border-border bg-white text-ink-2"
                    }`}
                  >
                    {i < idx ? "✓" : i + 1}
                  </span>
                  <span className={i === idx ? "font-semibold" : "text-ink-2"}>{s.label}</span>
                  {i === idx && running ? <span className="text-xs font-semibold text-accent">Current step</span> : null}
                </li>
              ))}
            </ol>
            {context.cancelReason ? (
              <p className="mt-3 text-sm text-ink-2">Cancelled: {context.cancelReason}</p>
            ) : null}

            {canUpdate && running ? (
              <div className="mt-4 border-t border-border pt-4">
                <h3 className="text-h3">Next step</h3>
                <div className="mt-2 flex flex-wrap gap-2">
                  {!isLast ? (
                    <ActionForm action={advanceWorkflowAction} submitLabel="Advance to next step" pendingLabel="Advancing…">
                      <input type="hidden" name="id" value={inst.id} />
                    </ActionForm>
                  ) : (
                    <ActionForm action={completeWorkflowAction} submitLabel="Complete workflow" pendingLabel="Completing…">
                      <input type="hidden" name="id" value={inst.id} />
                    </ActionForm>
                  )}
                </div>
                <details className="mt-3">
                  <summary className="cursor-pointer text-sm font-semibold text-accent">Cancel this workflow</summary>
                  <div className="mt-2">
                    <ActionForm
                      action={cancelWorkflowAction}
                      submitLabel="Cancel workflow"
                      pendingLabel="Cancelling…"
                      tone="danger"
                      confirm={{
                        title: "Cancel this workflow?",
                        confirmLabel: "Cancel workflow",
                        body: (
                          <p>
                            Cancelling stops the workflow at its current step with the reason you entered. A
                            cancelled workflow cannot be resumed — a new instance would have to be started.
                          </p>
                        ),
                      }}
                    >
                      <input type="hidden" name="id" value={inst.id} />
                      <label htmlFor="cancel-reason" className="hos-label">Why is it cancelled?</label>
                      <input id="cancel-reason" name="reason" className="hos-field mb-2" placeholder="e.g. Referral withdrawn by the sender" />
                    </ActionForm>
                  </div>
                </details>
              </div>
            ) : null}
            {!canUpdate && running ? (
              <div className="mt-4 border-t border-border pt-4">
                <p className="text-sm text-ink-2">
                  Only a Facility Manager or Organization Admin can move this workflow to the next step.
                </p>
              </div>
            ) : null}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Linked records</h2>
            {linkedDoc ? (
              <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                Document: <Link href={`/app/documents/${linkedDoc.id}`} className="font-semibold text-accent">{linkedDoc.title}</Link>
                {" · "}
                <StatusPill variant={linkedDoc.status === "filed" || linkedDoc.status === "verified" ? "success" : linkedDoc.status === "extracted" || linkedDoc.status === "classified" ? "info" : "warning"}>
                  {linkedDoc.status === "filed" ? "Filed" : linkedDoc.status === "verified" ? "Verified" : linkedDoc.status === "extracted" ? "Extracted" : linkedDoc.status === "classified" ? "Classified" : "Received"}
                </StatusPill>
              </p>
            ) : (
              <p className="mt-2 text-sm text-ink-2">No document linked to this instance.</p>
            )}
            {linkedTasks.map((t) => (
              <p key={t.id} className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                Task: <Link href={`/app/tasks/${t.id}`} className="font-semibold text-accent">{t.title}</Link>
                {" · "}{t.assignee ? t.assignee.name : "Needs an owner"} · {taskPill(t.status)}
              </p>
            ))}
            {linkedTasks.length === 0 ? <p className="mt-2 text-sm text-ink-2">No task linked yet — create one from the document or the inbox and this workflow moves on.</p> : null}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">History — what happened, and who did it</h2>
            {history.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No history yet.</p>
            ) : (
              <div className="mt-3">
                <Timeline
                  items={history.map((e) => ({
                    id: e.id,
                    time: formatDateTime(e.createdAt),
                    title: e.action,
                    detail: (
                      <>
                        {e.actor ? <PersonCell name={e.actor.name} size={22} /> : "System"}
                        {e.after && typeof e.after === "object" && (e.after as { step?: string }).step ? (
                          <span className="block">Step: {(e.after as { step?: string }).step}</span>
                        ) : null}
                      </>
                    ),
                  }))}
                />
              </div>
            )}
          </Card>
        </div>

        <aside className="min-w-0">
          <Card className="p-4">
            <h2 className="text-h2">Details</h2>
            <dl className="mt-3 space-y-3 text-sm">
              <div>
                <dt className="text-ink-2">Started by</dt>
                <dd className="mt-1 font-semibold">
                  {inst.startedBy ? <PersonCell name={inst.startedBy.name} size={32} /> : "Unknown"}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Started</dt>
                <dd>{formatDateTime(inst.startedAt)}</dd>
              </div>
              {inst.finishedAt ? (
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-2">Finished</dt>
                  <dd>{formatDateTime(inst.finishedAt)}</dd>
                </div>
              ) : null}
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Facility</dt>
                <dd>{inst.facility?.name ?? "Organisation-wide"}</dd>
              </div>
              <div>
                <dt className="text-ink-2">Template</dt>
                <dd>{inst.template.description ?? inst.template.name}</dd>
              </div>
              {context.source ? (
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-2">Started by</dt>
                  <dd>{context.source === "document-classification" ? "Automatic — referral classified" : context.source}</dd>
                </div>
              ) : null}
            </dl>
          </Card>
        </aside>
      </div>
    </div>
  );
}
