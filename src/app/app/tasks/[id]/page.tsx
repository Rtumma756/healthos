// Task detail — P6: one screen, one decision. The task, its history
// (append-only, newest last), and the next action for the person
// looking at it. Details live in a right-side rail (ADO pattern):
// assignee with avatar, created by, how long open, modified date.
// Transitions are server actions; completing someone else's task
// without reassignment is refused on the server.
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor, requireFacilityAccess, requireOrgAccess } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill, Timeline } from "@/components/design-system";
import { PersonCell } from "@/components/avatar";
import { priorityPill, taskPill } from "@/components/task-pill";
import { durationLabel } from "@/lib/format";
import { formatCalendarDate, formatDateTime } from "@/lib/dates";
import { transitionTaskAction } from "@/lib/actions";
import { ActionForm } from "@/components/action-form";
import { listAssigneesForFacility } from "@/lib/services/assignees";
import { getEntityAuditEvents } from "@/lib/services/audit-history";

export const dynamic = "force-dynamic";

const EVENT_LABEL: Record<string, string> = {
  created: "Created",
  "carried-forward": "Carried forward",
  accepted: "Accepted",
  reassigned: "Reassigned",
  completed: "Completed",
  reopened: "Reopened",
  escalated: "Escalated",
  note: "Note",
};

function docPill(status: string) {
  if (status === "filed" || status === "verified") return <StatusPill variant="success">{status === "filed" ? "Filed" : "Verified"}</StatusPill>;
  if (status === "extracted" || status === "classified") return <StatusPill variant="info">{status === "extracted" ? "Extracted" : "Classified"}</StatusPill>;
  return <StatusPill variant="warning">Received</StatusPill>;
}

function workflowPill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  if (status === "cancelled") return <StatusPill variant="neutral">Cancelled</StatusPill>;
  if (status === "waiting") return <StatusPill variant="warning">Waiting</StatusPill>;
  if (status === "failed") return <StatusPill variant="danger">Failed</StatusPill>;
  return <StatusPill variant="info">Running</StatusPill>;
}

function observationPill(status: string) {
  if (status === "closed") return <StatusPill variant="success">Closed</StatusPill>;
  if (status === "reviewed") return <StatusPill variant="info">Reviewed</StatusPill>;
  return <StatusPill variant="warning">Needs review</StatusPill>;
}

function syncJobPill(status: string) {
  if (status === "succeeded") return <StatusPill variant="success">Succeeded</StatusPill>;
  if (status === "partial") return <StatusPill variant="warning">Partial</StatusPill>;
  if (status === "failed") return <StatusPill variant="danger">Failed</StatusPill>;
  return <StatusPill variant="info">{status}</StatusPill>;
}

function voicePill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  if (status === "in_progress") return <StatusPill variant="warning">Needs review</StatusPill>;
  if (status === "transferred") return <StatusPill variant="info">Transferred</StatusPill>;
  if (status === "rejected_after_review") return <StatusPill variant="danger">Rejected after review</StatusPill>;
  return <StatusPill variant="warning">{status}</StatusPill>;
}

function referralPill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  if (status === "cancelled") return <StatusPill variant="neutral">Cancelled</StatusPill>;
  return <StatusPill variant="info">Open</StatusPill>;
}

export default async function TaskDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireSession();
  const db = getDb();
  const { id } = await params;
  const task = await db.task.findUnique({
    where: { id },
    include: { facility: true, assignee: true, createdBy: true },
  });
  if (!task) notFound();
  try {
    requireOrgAccess(ctx, task.organizationId);
    const allowed = await facilityIdsFor(db, ctx);
    requireFacilityAccess(ctx, allowed, task.facilityId);
  } catch {
    return <EmptyState title="You cannot view this task" body="This task belongs to another organisation or a facility you do not have access to." />;
  }
  const events = await db.taskEvent.findMany({
    where: { taskId: task.id },
    orderBy: { at: "asc" },
    include: { actor: true },
  });
  // Phase 2 (D8 fix): the reassign dropdown lists only users with
  // access to this task's facility — never every org user.
  const people = await listAssigneesForFacility(db, task.organizationId, task.facilityId);
  const linkedDoc =
    task.relatedEntityType === "document" && task.relatedEntityId
      ? await db.document.findUnique({ where: { id: task.relatedEntityId }, select: { id: true, title: true, status: true } })
      : null;
  const linkedWorkflow =
    task.relatedEntityType === "workflow" && task.relatedEntityId
      ? await db.workflowInstance.findUnique({
          where: { id: task.relatedEntityId },
          select: { id: true, currentStep: true, status: true, template: { select: { name: true } } },
        })
      : null;
  const linkedTask =
    task.relatedEntityType === "task" && task.relatedEntityId
      ? await db.task.findUnique({ where: { id: task.relatedEntityId }, select: { id: true, title: true, status: true } })
      : null;
  const linkedObservation =
    task.relatedEntityType === "observation" && task.relatedEntityId
      ? await db.ltcObservation.findUnique({
          where: { id: task.relatedEntityId },
          select: { id: true, status: true, residentReference: { select: { displayName: true, roomLabel: true } } },
        })
      : null;
  // D-1 fix round (D-4): a referral-linked follow-up task had no way
  // back to its referral — every other linked type has one on this page.
  const linkedReferral =
    task.relatedEntityType === "referral" && task.relatedEntityId
      ? await db.clinicReferral.findUnique({
          where: { id: task.relatedEntityId },
          select: { id: true, referenceNo: true, status: true },
        })
      : null;
  const linkedSyncJob =
    task.relatedEntityType === "sync-job" && task.relatedEntityId
      ? await db.integrationSyncJob.findUnique({
          where: { id: task.relatedEntityId },
          select: { id: true, status: true, kind: true, connectionId: true },
        })
      : null;
  const linkedVoiceCall =
    task.relatedEntityType === "voice-call" && task.relatedEntityId
      ? await db.voiceCall.findUnique({
          where: { id: task.relatedEntityId },
          select: { id: true, status: true, callerName: true },
        })
      : null;
  const acceptedEvent = events.find((e) => e.type === "accepted");
  const auditHistory = await getEntityAuditEvents(db, ctx, "Task", task.id);
  const canUpdate = hasPermission(ctx.user.roles, "tasks", "update");
  const canCreateTasks = hasPermission(ctx.user.roles, "tasks", "create");
  const isAssignee = task.assigneeId === ctx.user.id;
  const isManager = ctx.user.roles.includes("Organization Admin") || ctx.user.roles.includes("Facility Manager");
  const openFor = durationLabel(task.createdAt, task.completedAt ?? new Date());

  return (
    <div>
      <PageHeader
        title={task.title}
        sub={`${task.facility?.name ?? "Organisation-wide"} · ${task.module === "ltc" ? "LTC Operations" : task.module === "clinic" ? "Clinic Operations" : "Shared"} · created by ${task.createdBy?.name ?? "unknown"}`}
        action={<Link href="/app/tasks" className="text-sm font-semibold text-accent">← All tasks</Link>}
      />

      <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              {taskPill(task.status)}
              {priorityPill(task.priority)}
              {task.escalated && <StatusPill variant="danger">Escalated</StatusPill>}
            </div>
            {task.description ? <p className="mt-3 text-sm">{task.description}</p> : null}
            {linkedDoc || linkedWorkflow || linkedTask || linkedObservation || linkedSyncJob || linkedVoiceCall || linkedReferral || task.relatedEntityType === "communication" ? (
              <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-ink-2">
                From:{" "}
                {linkedDoc ? (
                  <>
                    Document — <Link href={`/app/documents/${linkedDoc.id}`} className="font-semibold text-accent">{linkedDoc.title}</Link> · {docPill(linkedDoc.status)}
                  </>
                ) : linkedWorkflow ? (
                  <>
                    Workflow — <Link href={`/app/workflows/${linkedWorkflow.id}`} className="font-semibold text-accent">{linkedWorkflow.template.name}</Link> · step {linkedWorkflow.currentStep ?? "—"} · {workflowPill(linkedWorkflow.status)}
                  </>
                ) : linkedObservation ? (
                  <>
                    Observation — <Link href={`/app/ltc/observations/${linkedObservation.id}`} className="font-semibold text-accent">{linkedObservation.residentReference.displayName}{linkedObservation.residentReference.roomLabel ? ` (${linkedObservation.residentReference.roomLabel})` : ""}</Link> · {observationPill(linkedObservation.status)}
                  </>
                ) : linkedTask ? (
                  <>
                    Task — <Link href={`/app/tasks/${linkedTask.id}`} className="font-semibold text-accent">{linkedTask.title}</Link> · {taskPill(linkedTask.status)}
                  </>
                ) : linkedSyncJob ? (
                  <>
                    Sync job — <Link href={`/app/integrations/${linkedSyncJob.connectionId}/jobs/${linkedSyncJob.id}`} className="font-semibold text-accent">{linkedSyncJob.kind} sync</Link> · {syncJobPill(linkedSyncJob.status)}
                  </>
                ) : linkedVoiceCall ? (
                  <>
                    Voice call — <Link href={`/app/voice/calls/${linkedVoiceCall.id}`} className="font-semibold text-accent">{linkedVoiceCall.callerName ?? "Simulated call"}</Link> · {voicePill(linkedVoiceCall.status)}
                  </>
                ) : linkedReferral ? (
                  <>
                    Referral — <Link href={`/app/clinics/referrals/${linkedReferral.id}`} className="font-semibold text-accent">Back to referral {linkedReferral.referenceNo}</Link> · {referralPill(linkedReferral.status)}
                  </>
                ) : (
                  <>Inbox message — <Link href="/app/inbox" className="font-semibold text-accent">open the inbox</Link></>
                )}
              </p>
            ) : null}
            {canCreateTasks ? (
              <p className="mt-3 text-sm">
                <Link
                  href={`/app/tasks/new?relatedEntityType=task&relatedEntityId=${task.id}`}
                  className="font-semibold text-accent"
                >
                  Create follow-up task →
                </Link>
              </p>
            ) : null}

            {canUpdate && task.status !== "done" && (
              <div className="mt-4 border-t border-border pt-4">
                <h3 className="text-h3">Next step</h3>
                <div className="mt-2 flex flex-wrap gap-2">
                  {task.status === "open" && (isAssignee || isManager) && !acceptedEvent && (
                    <ActionForm action={transitionTaskAction} submitLabel="Accept — I own this" pendingLabel="Accepting…">
                      <input type="hidden" name="id" value={task.id} />
                      <input type="hidden" name="transition" value="accept" />
                    </ActionForm>
                  )}
                  {acceptedEvent && (
                    <span className="inline-flex min-h-12 items-center text-sm font-semibold text-good">
                      ✓ Accepted by {acceptedEvent.actor?.name ?? "the assignee"} · {formatDateTime(acceptedEvent.at)}
                    </span>
                  )}
                  {task.status === "open" && (
                    <ActionForm action={transitionTaskAction} submitLabel="Start work" pendingLabel="Starting…">
                      <input type="hidden" name="id" value={task.id} />
                      <input type="hidden" name="transition" value="start" />
                    </ActionForm>
                  )}
                  {(isAssignee || isManager) && (
                    <ActionForm action={transitionTaskAction} submitLabel="Complete" pendingLabel="Completing…">
                      <input type="hidden" name="id" value={task.id} />
                      <input type="hidden" name="transition" value="complete" />
                      <input type="hidden" name="note" value="Completed." />
                    </ActionForm>
                  )}
                  <ActionForm action={transitionTaskAction} submitLabel="Escalate" pendingLabel="Escalating…">
                    <input type="hidden" name="id" value={task.id} />
                    <input type="hidden" name="transition" value="escalate" />
                  </ActionForm>
                </div>
                {!isAssignee && !isManager && (
                  <p className="mt-2 text-sm text-ink-2">
                    Only {task.assignee?.name ?? "the assigned person"} (or a manager) can complete this task. Ask for a reassignment first.
                  </p>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <ActionForm action={transitionTaskAction} submitLabel="Carry to next shift" pendingLabel="Carrying…">
                    <input type="hidden" name="id" value={task.id} />
                    <input type="hidden" name="transition" value="carry-forward" />
                    <input type="hidden" name="originShift" value="Next shift" />
                  </ActionForm>
                </div>
                <details className="mt-3">
                  <summary className="cursor-pointer text-sm font-semibold text-accent">Reassign to someone else</summary>
                  <div className="mt-2">
                    <ActionForm action={transitionTaskAction} submitLabel="Reassign" pendingLabel="Reassigning…">
                      <input type="hidden" name="id" value={task.id} />
                      <input type="hidden" name="transition" value="reassign" />
                      <label htmlFor="reassign-assignee" className="hos-label">Reassign to</label>
                      <select id="reassign-assignee" name="assigneeId" className="hos-field mb-2" defaultValue="">
                        <option value="" disabled>Choose a person…</option>
                        {people.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                      <p className="text-xs text-ink-2">Only people with access to this task’s facility are listed.</p>
                    </ActionForm>
                  </div>
                </details>
              </div>
            )}
            {canUpdate && task.status === "done" && (
              <div className="mt-4 border-t border-border pt-4">
                <ActionForm action={transitionTaskAction} submitLabel="Reopen task" pendingLabel="Reopening…">
                  <input type="hidden" name="id" value={task.id} />
                  <input type="hidden" name="transition" value="reopen" />
                </ActionForm>
              </div>
            )}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">History — what happened, and who did it</h2>
            {events.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No history yet.</p>
            ) : (
              <div className="mt-3">
                <Timeline
                  items={events.map((e) => ({
                    id: e.id,
                    time: formatDateTime(e.at),
                    title: EVENT_LABEL[e.type] ?? e.type,
                    detail: (
                      <>
                        {e.actor ? <PersonCell name={e.actor.name} size={22} /> : "System"}
                        {e.detail ? <span className="block">{e.detail}</span> : null}
                      </>
                    ),
                  }))}
                />
              </div>
            )}
            <p className="mt-3 text-sm text-ink-2">
              History is append-only: entries can never be edited or deleted, so this record is the supervisor’s source of truth.
            </p>
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Audit history — every change to this task</h2>
            {auditHistory.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No audit events yet.</p>
            ) : (
              <div className="mt-3">
                <Timeline
                  items={auditHistory.map((e) => ({
                    id: e.id,
                    time: formatDateTime(e.createdAt),
                    title: e.action,
                    detail: e.actor ? <PersonCell name={e.actor.name} size={22} /> : "System",
                  }))}
                />
              </div>
            )}
            <p className="mt-3 text-sm">
              <Link href="/app/audit" className="font-semibold text-accent">See the full audit log →</Link>
            </p>
          </Card>
        </div>

        <aside className="min-w-0">
          <Card className="p-4">
            <h2 className="text-h2">Details</h2>
            <dl className="mt-3 space-y-3 text-sm">
              <div>
                <dt className="text-ink-2">Assigned to</dt>
                <dd className="mt-1 font-semibold">
                  {task.assignee ? <PersonCell name={task.assignee.name} size={32} /> : "Needs an owner"}
                </dd>
              </div>
              <div>
                <dt className="text-ink-2">Created by</dt>
                <dd className="mt-1">
                  {task.createdBy ? <PersonCell name={task.createdBy.name} size={32} /> : "Unknown"}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Created</dt>
                <dd>{formatDateTime(task.createdAt)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Open for</dt>
                <dd className="font-semibold">{openFor}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Due</dt>
                <dd>{task.dueAt ? formatCalendarDate(task.dueAt) : "No due date"}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Priority</dt>
                <dd>{priorityPill(task.priority)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Last modified</dt>
                <dd>{formatDateTime(task.updatedAt)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Facility</dt>
                <dd>{task.facility?.name ?? "Organisation-wide"}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Module</dt>
                <dd>{task.module === "ltc" ? "LTC Operations" : task.module === "clinic" ? "Clinic Operations" : "Shared"}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Shift of origin</dt>
                <dd>{task.originShift ?? "—"}</dd>
              </div>
              {task.completedAt ? (
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-2">Completed</dt>
                  <dd>{formatDateTime(task.completedAt)}</dd>
                </div>
              ) : null}
              {task.completedNote ? (
                <div>
                  <dt className="text-ink-2">Completion note</dt>
                  <dd className="mt-0.5">{task.completedNote}</dd>
                </div>
              ) : null}
            </dl>
          </Card>
        </aside>
      </div>
    </div>
  );
}
