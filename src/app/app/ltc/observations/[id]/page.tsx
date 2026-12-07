// Observation detail — Phase 4, design pack screen 04 with real data.
// Header: resident → room, recorded time (Toronto), attention level,
// review state. Left: observation card (topics, flags, note,
// recorder, shift), review card, tasks card (tap to mark done, live
// "n of m" counts), edit history (versions), timeline from audit +
// task events, close section with the live open-task count (M1 —
// total − done, never hardcoded). Right rail (ADO pattern): status,
// review target / overdue-by, resident reference, people, dates,
// retention note.
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { Callout, Card, EmptyState, PageHeader, Stepper } from "@/components/ui";
import { StatusPill } from "@/components/design-system";
import { Avatar, PersonCell } from "@/components/avatar";
import { formatCalendarDate, formatDate, formatDateTime } from "@/lib/dates";
import { ActionForm } from "@/components/action-form";
import {
  closeObservationAction,
  reopenObservationAction,
  reviewObservationAction,
  updateObservationAction,
} from "@/lib/actions";
import { transitionTaskAction } from "@/lib/actions";
import { getObservationDetail, OBSERVATION_FLAGS, OBSERVATION_TOPICS, REVIEW_DECISIONS, reviewStateLabel } from "@/lib/services/observations";
import { getEntityAuditEvents } from "@/lib/services/audit-history";

export const dynamic = "force-dynamic";

function statusPill(status: string) {
  if (status === "closed") return <StatusPill variant="success">Closed</StatusPill>;
  if (status === "reviewed") return <StatusPill variant="info">Reviewed</StatusPill>;
  return <StatusPill variant="warning">Needs review</StatusPill>;
}

function attentionPill(level: string) {
  if (level === "escalated") return <StatusPill variant="danger">Escalated</StatusPill>;
  if (level === "watch") return <StatusPill variant="warning">Watch</StatusPill>;
  return <StatusPill variant="neutral">Routine</StatusPill>;
}

export default async function ObservationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireSession();
  const db = getDb();
  const { id } = await params;
  let detail;
  try {
    detail = await getObservationDetail(db, ctx, id);
  } catch {
    return <EmptyState title="You cannot view this observation" body="This observation belongs to another organisation or a facility you do not have access to." />;
  }
  if (!detail) notFound();
  const { observation, resident, recordedByName, reviewedByName, tasks, taskEvents, versions, workflow, tasksTotal, tasksDone, openTasks, review, canReview, canManage, canEdit, canCreateTask } = detail;
  const history = await getEntityAuditEvents(db, ctx, "LtcObservation", observation.id);
  const timeline = [
    ...history.map((e) => ({ at: e.createdAt, label: e.action, by: e.actor?.name ?? "System", kind: "audit" as const })),
    ...taskEvents.map((e) => ({ at: e.at, label: `Task ${e.type}${e.detail ? ` — ${e.detail}` : ""}`, by: e.actor?.name ?? "System", kind: "task" as const })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  const stepIndex = observation.status === "closed" ? 3 : observation.status === "reviewed" ? 2 : 1;
  const canUpdateTasks = hasPermission(ctx.user.roles, "tasks", "update");
  const isAssignee = (taskAssigneeId: string | null) => taskAssigneeId === ctx.user.id;
  const isManager = ctx.user.roles.includes("Organization Admin") || ctx.user.roles.includes("Facility Manager");

  return (
    <div>
      <PageHeader
        title={`${resident.displayName}${resident.roomLabel ? ` — ${resident.roomLabel}` : ""}`}
        sub={`Recorded ${formatDateTime(observation.recordedAt)} · by ${recordedByName} · ${reviewStateLabel(review)}`}
        action={<Link href="/app/ltc" className="text-sm font-semibold text-accent">← All observations</Link>}
      />
      <Stepper steps={["Recorded", "Reviewed", "Follow-up done"]} current={stepIndex} />

      <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              {statusPill(observation.status)}
              {attentionPill(observation.attentionLevel)}
              {observation.escalated ? <StatusPill variant="danger">Escalated</StatusPill> : null}
            </div>
            <dl className="mt-3 space-y-2 text-sm">
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Resident</dt><dd className="font-semibold"><PersonCell name={resident.displayName} size={28} />{resident.roomLabel ? ` · ${resident.roomLabel}` : ""}{resident.ageYears != null ? ` · ${resident.ageYears} years old` : ""}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Topics</dt><dd className="font-semibold">{observation.topics.length > 0 ? observation.topics.join(" · ") : "—"}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Flags</dt><dd>{observation.flags.length > 0 ? observation.flags.join(", ") : "None — routine"}</dd></div>
              <div><dt className="text-ink-2">What was noticed</dt><dd className="mt-1">{observation.note || "—"}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Shift</dt><dd>{observation.shiftLabel ?? "—"}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Recorded</dt><dd>{formatDateTime(observation.recordedAt)}</dd></div>
            </dl>
            <p className="mt-3 text-xs text-ink-2">
              Flags are plain-language routing to a person, not a diagnosis or a care instruction. This record is admin coordination — HealthOS is never the clinical record.
            </p>
            {canEdit && observation.status !== "closed" ? (
              <details className="mt-4 border-t border-border pt-3">
                <summary className="cursor-pointer text-sm font-semibold text-accent">Edit this observation</summary>
                <div className="mt-3">
                  <ActionForm action={updateObservationAction} submitLabel="Save changes" pendingLabel="Saving…">
                    <input type="hidden" name="id" value={observation.id} />
                    <p className="mb-2 text-sm font-semibold">Topics</p>
                    <div className="mb-2 flex flex-wrap gap-2">
                      {OBSERVATION_TOPICS.map((t) => (
                        <label key={t} className="inline-flex items-center gap-1 rounded-full border border-border px-3 py-1.5 text-sm">
                          <input type="checkbox" name="topics" value={t} defaultChecked={observation.topics.includes(t)} /> {t}
                        </label>
                      ))}
                    </div>
                    <p className="mb-2 text-sm font-semibold">Flags</p>
                    <div className="mb-2 flex flex-wrap gap-2">
                      {OBSERVATION_FLAGS.map((f) => (
                        <label key={f} className="inline-flex items-center gap-1 rounded-full border border-border px-3 py-1.5 text-sm">
                          <input type="checkbox" name="flags" value={f} defaultChecked={observation.flags.includes(f)} /> {f}
                        </label>
                      ))}
                    </div>
                    <label htmlFor="edit-note" className="mb-1 block text-xs font-semibold text-ink-2">Note</label>
                    <textarea id="edit-note" name="note" defaultValue={observation.note} rows={3} className="mb-2 w-full rounded-md border border-border bg-white px-3 py-2 text-sm" />
                    {observation.status === "reviewed" ? (
                      <>
                        <label htmlFor="edit-reason" className="mb-1 block text-xs font-semibold text-ink-2">Why is this reviewed observation being changed? (required — kept with the new version)</label>
                        <input id="edit-reason" name="editReason" placeholder="e.g. the note missed that lunch was half-eaten" className="mb-2 w-full rounded-md border border-border bg-white px-3 py-2 text-sm" />
                        <p className="mb-2 text-xs text-ink-2">A reviewed observation is never rewritten in place — this edit is kept as a new version and the original stays readable below.</p>
                      </>
                    ) : null}
                  </ActionForm>
                </div>
              </details>
            ) : null}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Review</h2>
            {observation.status === "recorded" ? (
              <p className="mt-2 text-sm text-ink-2">
                Waiting for review{review.targetAt ? ` — target ${formatDateTime(review.targetAt)}` : ""}.
                {canReview ? " Check the resident, topics, flags and note, then decide what happens next." : " A Facility Manager or Organization Admin can do this."}
              </p>
            ) : (
              <dl className="mt-2 space-y-2 text-sm">
                <div className="flex justify-between gap-4"><dt className="text-ink-2">Reviewed by</dt><dd className="font-semibold">{reviewedByName ? <PersonCell name={reviewedByName} size={22} /> : "—"}{observation.reviewedAt ? ` · ${formatDateTime(observation.reviewedAt)}` : ""}</dd></div>
                <div className="flex justify-between gap-4"><dt className="text-ink-2">Attention level</dt><dd>{attentionPill(observation.attentionLevel)}</dd></div>
                <div><dt className="text-ink-2">Review note</dt><dd className="mt-1">{observation.reviewNote ?? "—"}</dd></div>
                {canReview && observation.status === "reviewed" ? (
                  <p className="text-xs text-ink-2">Review again below to change the decision — for example, to record no-action after an escalation.</p>
                ) : null}
              </dl>
            )}
            {observation.status !== "closed" && canReview ? (
              <div className="mt-3">
                <ActionForm action={reviewObservationAction} submitLabel="Save review" pendingLabel="Saving…">
                  <input type="hidden" name="id" value={observation.id} />
                  <label htmlFor="rev-decision" className="mb-1 block text-xs font-semibold text-ink-2">What happens next?</label>
                  <select id="rev-decision" name="decision" defaultValue="task" className="mb-2 w-full rounded-md border border-border bg-white px-3 py-2 text-sm">
                    {REVIEW_DECISIONS.map((d) => (
                      <option key={d} value={d}>
                        {d === "no-action" ? "No action needed" : d === "task" ? "Create a follow-up task" : "Escalate"}
                      </option>
                    ))}
                  </select>
                  <label htmlFor="rev-level" className="mb-1 block text-xs font-semibold text-ink-2">Attention level</label>
                  <select id="rev-level" name="attentionLevel" defaultValue={observation.attentionLevel} className="mb-2 w-full rounded-md border border-border bg-white px-3 py-2 text-sm">
                    <option value="none">Routine</option>
                    <option value="watch">Watch</option>
                    <option value="escalated">Escalated</option>
                  </select>
                  <label htmlFor="rev-note" className="mb-1 block text-xs font-semibold text-ink-2">Review note (required when no action is needed)</label>
                  <input id="rev-note" name="reviewNote" placeholder="e.g. no follow-up needed — eating normally at dinner" className="mb-2 w-full rounded-md border border-border bg-white px-3 py-2 text-sm" />
                </ActionForm>
              </div>
            ) : observation.status === "recorded" ? (
              <p className="mt-2 text-sm text-ink-2">Only a Facility Manager or Organization Admin can review a flagged observation.</p>
            ) : null}
          </Card>

          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-h2">Follow-up tasks — {tasksDone} of {tasksTotal} done</h2>
              {observation.status !== "closed" && canCreateTask ? (
                <Link href={`/app/tasks/new?relatedEntityType=observation&relatedEntityId=${observation.id}`} className="text-sm font-semibold text-accent">Create follow-up task →</Link>
              ) : null}
            </div>
            {tasks.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No follow-up tasks yet — {canManage ? "create one to get this observation moving." : "a Facility Manager or Organization Admin can create one."}</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {tasks.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                    <span>
                      <Link href={`/app/tasks/${t.id}`} className="font-semibold text-ink hover:text-accent">{t.title}</Link>
                      <span className="block text-xs text-ink-2">
                        {t.assignee ? <PersonCell name={t.assignee.name} size={22} /> : "Needs an owner"} · {t.status}
                        {t.dueAt ? ` · due ${formatCalendarDate(t.dueAt)}` : ""}
                      </span>
                    </span>
                    {t.status !== "done" && observation.status !== "closed" && canUpdateTasks && (isAssignee(t.assigneeId) || isManager) ? (
                      <span className="flex gap-2">
                        <ActionForm action={transitionTaskAction} submitLabel="Accept" pendingLabel="Accepting…">
                          <input type="hidden" name="id" value={t.id} />
                          <input type="hidden" name="transition" value="accept" />
                        </ActionForm>
                        <ActionForm action={transitionTaskAction} submitLabel="Mark done" pendingLabel="Saving…">
                          <input type="hidden" name="id" value={t.id} />
                          <input type="hidden" name="transition" value="complete" />
                        </ActionForm>
                      </span>
                    ) : t.status === "done" ? (
                      <span className="text-xs font-bold text-good">✓ Done</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {versions.length > 0 ? (
            <Card className="p-4">
              <h2 className="text-h2">Edit history — versions ({versions.length})</h2>
              <ol className="mt-3 space-y-3">
                {versions.map((v) => (
                  <li key={v.id} className="border-l-2 border-accent pl-3 text-sm">
                    <p className="font-semibold">Version {v.versionNo}{v.versionNo === 1 ? " — original as reviewed" : ""}</p>
                    <p>Topics: {v.topics.length > 0 ? v.topics.join(" · ") : "—"} · Flags: {v.flags.length > 0 ? v.flags.join(", ") : "none"}</p>
                    <p>{v.note}</p>
                    <p className="text-ink-2">
                      {v.editedBy ? <PersonCell name={v.editedBy.name} size={22} /> : "Unknown"} · {formatDateTime(v.editedAt)}
                      {v.editReason ? ` · ${v.editReason}` : ""}
                    </p>
                  </li>
                ))}
              </ol>
            </Card>
          ) : null}

          <Card className="p-4">
            <h2 className="text-h2">Close this observation</h2>
            {observation.status === "closed" ? (
              <div className="mt-2">
                <p className="text-sm text-ink-2">
                  This observation is closed
                  {observation.closedAt ? ` — closed ${formatDateTime(observation.closedAt)}` : ""}.
                </p>
                {canManage ? (
                  <div className="mt-3">
                    <ActionForm action={reopenObservationAction} submitLabel="Reopen this observation" pendingLabel="Reopening…">
                      <input type="hidden" name="id" value={observation.id} />
                      <label htmlFor="reopen-reason" className="mb-1 block text-xs font-semibold text-ink-2">Why is it reopened?</label>
                      <input id="reopen-reason" name="reason" placeholder="e.g. the follow-up needs to continue" className="mb-2 w-full rounded-md border border-border bg-white px-3 py-2 text-sm" />
                    </ActionForm>
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-ink-2">Only a Facility Manager or Organization Admin can reopen it.</p>
                )}
              </div>
            ) : (
              <div className="mt-2">
                {observation.status === "recorded" ? (
                  <Callout tone="warn">This observation is still waiting for review — a Facility Manager or Organization Admin reviews it first.</Callout>
                ) : openTasks > 0 ? (
                  <Callout tone="warn">{openTasks} of {tasksTotal} follow-up {tasksTotal === 1 ? "task is" : "tasks are"} still open — finish {openTasks === 1 ? "it" : "them"} before closing.</Callout>
                ) : (
                  <Callout tone="good">Ready to close — all {tasksTotal} {tasksTotal === 1 ? "task" : "tasks"} done{observation.reviewNote ? " (or no action was recorded)" : ""}.</Callout>
                )}
                {canManage ? (
                  <div className="mt-3">
                    <ActionForm action={closeObservationAction} submitLabel="Mark observation closed" pendingLabel="Closing…">
                      <input type="hidden" name="id" value={observation.id} />
                    </ActionForm>
                  </div>
                ) : (
                  <p className="mt-3 text-sm text-ink-2">Only a Facility Manager or Organization Admin can close an observation.</p>
                )}
              </div>
            )}
            {workflow ? (
              <p className="mt-3 text-sm text-ink-2">
                Workflow: <Link href={`/app/workflows/${workflow.id}`} className="font-semibold text-accent">{workflow.template.name}</Link>
                {" · "}step {workflow.currentStep ?? "—"} · {workflow.status}
              </p>
            ) : null}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">History — what happened, and who did it</h2>
            {timeline.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No history yet.</p>
            ) : (
              <ol className="mt-2 space-y-3">
                {timeline.map((e, i) => (
                  <li key={`${e.kind}-${i}`} className="border-l-2 border-accent pl-3 text-sm">
                    <p className="font-semibold">{e.label}</p>
                    <p className="text-ink-2">{e.by} · {formatDateTime(e.at)}</p>
                  </li>
                ))}
              </ol>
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
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Status</dt><dd>{statusPill(observation.status)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Attention</dt><dd>{attentionPill(observation.attentionLevel)}</dd></div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Review</dt>
                <dd className="font-semibold">{reviewStateLabel(review)}{review.targetAt && observation.status === "recorded" ? ` · target ${formatDateTime(review.targetAt)}` : ""}</dd>
              </div>
              <div>
                <dt className="text-ink-2">Resident</dt>
                <dd className="mt-1 font-semibold"><PersonCell name={resident.displayName} size={28} />{resident.roomLabel ? ` · ${resident.roomLabel}` : ""}{resident.ageYears != null ? ` · ${resident.ageYears} years old` : ""}</dd>
              </div>
              <div>
                <dt className="text-ink-2">Recorder</dt>
                <dd className="mt-1"><PersonCell name={recordedByName} size={28} /></dd>
              </div>
              <div>
                <dt className="text-ink-2">Assignees</dt>
                <dd className="mt-1 space-y-1">
                  {tasks.filter((t) => t.assignee).length === 0 ? (
                    <span className="text-ink-2">No one assigned yet.</span>
                  ) : (
                    tasks.filter((t) => t.assignee).map((t) => (
                      <p key={t.id}><PersonCell name={t.assignee!.name} size={28} /> <span className="text-xs text-ink-2">· {t.title}</span></p>
                    ))
                  )}
                </dd>
              </div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Recorded</dt><dd>{formatDateTime(observation.recordedAt)}</dd></div>
              {observation.reviewedAt ? <div className="flex justify-between gap-4"><dt className="text-ink-2">Reviewed</dt><dd>{formatDateTime(observation.reviewedAt)}</dd></div> : null}
              {observation.closedAt ? <div className="flex justify-between gap-4"><dt className="text-ink-2">Closed</dt><dd>{formatDateTime(observation.closedAt)}</dd></div> : null}
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Last modified</dt><dd>{formatDateTime(observation.updatedAt)}</dd></div>
            </dl>
            <p className="mt-4 border-t border-border pt-3 text-xs text-ink-2">
              Retention: this record follows the organisation’s retention. Observation records are admin coordination, not a clinical record — the source system stays authoritative.
            </p>
            <p className="mt-2 text-sm">
              <Link href="/app/reports?module=ltc" className="font-semibold text-accent">Operational reports →</Link>
            </p>
          </Card>
          {tasks.length > 0 ? (
            <Card className="mt-4 p-4">
              <h2 className="text-h2">People</h2>
              <div className="mt-2 flex flex-wrap gap-2">
                {[...new Map(tasks.filter((t) => t.assignee).map((t) => [t.assignee!.id, t.assignee!.name])).entries()].map(([uid, name]) => (
                  <span key={uid} className="inline-flex items-center gap-2 rounded-full border border-border px-2 py-1 text-sm">
                    <Avatar name={name} size={24} /> {name}
                  </span>
                ))}
              </div>
            </Card>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
