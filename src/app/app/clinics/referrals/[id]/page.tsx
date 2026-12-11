// Referral detail — Phase 3, design pack screen 03 with real data.
// Header: patient → specialist, reference no., waiting time, urgency,
// SLA state. Steps: Review → Tasks → Follow-up & close. Left: record
// card with Extracted/Verified evidence, tasks card (tap to mark done,
// live "n of m" counts), follow-up form + list, timeline from audit +
// task events, close section with the live open-task count (M1 —
// total − done, never hardcoded). Right rail (ADO pattern): status,
// SLA, source document, people, dates, retention note.
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { Callout, Card, EmptyState, PageHeader, Stepper } from "@/components/ui";
import { StatusPill, Timeline } from "@/components/design-system";
import { taskPill } from "@/components/task-pill";
import { Avatar, PersonCell } from "@/components/avatar";
import { formatCalendarDate, formatDate, formatDateTime } from "@/lib/dates";
import { ActionForm } from "@/components/action-form";
import {
  cancelReferralAction,
  completeReferralAction,
  recordFollowUpAction,
  reopenReferralAction,
  requestOutboundUpdateAction,
  updateReferralAction,
} from "@/lib/actions";
import { transitionTaskAction } from "@/lib/actions";
import { getReferralDetail, FOLLOW_UP_TYPES, slaLabel } from "@/lib/services/referrals";
import { getEntityAuditEvents } from "@/lib/services/audit-history";
import type { ExtractedField } from "@/lib/ai/local-engine";

export const dynamic = "force-dynamic";

function statusPill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  if (status === "cancelled") return <StatusPill variant="neutral">Cancelled</StatusPill>;
  return <StatusPill variant="info">Open</StatusPill>;
}

function appointmentPill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  if (status === "cancelled") return <StatusPill variant="neutral">Cancelled</StatusPill>;
  if (status === "no-show") return <StatusPill variant="warning">No-show</StatusPill>;
  return <StatusPill variant="info">Booked</StatusPill>;
}

function workflowPill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  if (status === "cancelled") return <StatusPill variant="neutral">Cancelled</StatusPill>;
  if (status === "waiting") return <StatusPill variant="warning">Waiting</StatusPill>;
  if (status === "failed") return <StatusPill variant="danger">Failed</StatusPill>;
  return <StatusPill variant="info">Running</StatusPill>;
}

export default async function ReferralDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireSession();
  const db = getDb();
  const { id } = await params;
  let detail;
  try {
    detail = await getReferralDetail(db, ctx, id);
  } catch {
    return <EmptyState title="You cannot view this referral" body="This referral belongs to another organisation or a facility you do not have access to." />;
  }
  if (!detail) notFound();
  const { referral, patient, tasks, taskEvents, followUps, appointments, workflow, tasksTotal, tasksDone, openTasks, sla, canManage, canRecordFollowUp } = detail;
  // Phase 5: the Northview connection at this facility, for sending
  // a booked appointment to the simulated EMR (approval happens on
  // the connector detail page — this only drafts the update).
  const northviewConnection = await db.integrationConnection.findFirst({
    where: { organizationId: ctx.user.organizationId, facilityId: referral.facilityId, externalSystem: { name: "Northview EMR (simulated)" } },
    select: { id: true },
  });
  // Booking diary (Dec 10, 2026): rooms this referral's clinic can
  // book into, for the follow-up form's appointment slot.
  const rooms = await db.location.findMany({
    where: { organizationId: ctx.user.organizationId, facilityId: referral.facilityId, kind: { in: ["room", "clinic-room"] } },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  const canSendOutbound = hasPermission(ctx.user.roles, "integrations", "update") && !!northviewConnection;
  const doc = await db.document.findUnique({
    where: { id: referral.documentId },
    include: { aiJobs: { include: { results: true } } },
  });
  const extractionJob = doc?.aiJobs.find((j) => j.kind === "extraction");
  const fields = (((extractionJob?.results[0]?.output ?? {}) as { fields?: ExtractedField[] }).fields ?? []);
  const history = await getEntityAuditEvents(db, ctx, "ClinicReferral", referral.id);
  const timeline = [
    ...history.map((e) => ({ at: e.createdAt, label: e.action, by: e.actor?.name ?? "System", kind: "audit" as const })),
    ...taskEvents.map((e) => ({ at: e.at, label: `Task ${e.type}${e.detail ? ` — ${e.detail}` : ""}`, by: e.actor?.name ?? "System", kind: "task" as const })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  const stepIndex = referral.status !== "open" ? 3 : workflow?.currentStep === "follow-up-done" ? 3 : workflow?.currentStep === "reviewed" || workflow?.currentStep === "task-assigned" ? 2 : 1;
  const canUpdateTasks = hasPermission(ctx.user.roles, "tasks", "update");
  const isAssignee = (taskAssigneeId: string | null) => taskAssigneeId === ctx.user.id;
  const isManager = ctx.user.roles.includes("Organization Admin") || ctx.user.roles.includes("Facility Manager");

  return (
    <div>
      <PageHeader
        title={`${patient.displayName} → ${referral.referredTo}`}
        sub={`${referral.referenceNo} · ${referral.urgency === "urgent" ? "Urgent" : "Routine"} · waiting ${sla.waitingDays} ${sla.waitingDays === 1 ? "day" : "days"} · ${slaLabel(sla)}`}
        action={<Link href="/app/clinics" className="text-sm font-semibold text-accent">← All referrals</Link>}
      />
      <Stepper steps={["Review", "Tasks", "Follow-up & close"]} current={stepIndex} />

      <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              {statusPill(referral.status)}
              <StatusPill variant={referral.urgency === "urgent" ? "danger" : "neutral"}>{referral.urgency === "urgent" ? "Urgent" : "Routine"}</StatusPill>
              <StatusPill variant={sla.overdue ? "danger" : "success"}>{slaLabel(sla)}</StatusPill>
            </div>
            <dl className="mt-3 space-y-2 text-sm">
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Patient</dt><dd className="font-semibold"><PersonCell name={patient.displayName} size={28} />{patient.ageYears != null ? ` · ${patient.ageYears} years old` : ""}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Referred to</dt><dd className="font-semibold">{referral.referredTo}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Reason</dt><dd>{referral.reason}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Referred by</dt><dd>{referral.referringPhysician}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Referral date</dt><dd>{formatCalendarDate(referral.referralDate)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Target date</dt><dd className="font-semibold">{formatCalendarDate(referral.targetDate)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Source document</dt><dd>{doc ? <Link href={`/app/documents/${doc.id}`} className="font-semibold text-accent">{doc.title}</Link> : "—"}</dd></div>
            </dl>
            {fields.length > 0 ? (
              <div className="mt-4 border-t border-border pt-3">
                <h3 className="text-sm font-semibold">What the letter said — checked by a person</h3>
                <ul className="mt-2 space-y-1 text-sm">
                  {fields.map((f) => (
                    <li key={f.key} className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{f.label}:</span> {f.correctedValue ?? f.value}{" "}
                      {f.verified ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-good bg-white px-2 py-0.5 text-xs font-bold text-good">✓ Verified</span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full border border-dashed border-border bg-white px-2 py-0.5 text-xs font-bold text-ink-2">Extracted</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {canManage && referral.status === "open" ? (
              <details className="mt-4 border-t border-border pt-3">
                <summary className="cursor-pointer text-sm font-semibold text-accent">Edit this referral</summary>
                <div className="mt-3">
                  <ActionForm action={updateReferralAction} submitLabel="Save changes" pendingLabel="Saving…">
                    <input type="hidden" name="id" value={referral.id} />
                    <label htmlFor="edit-referredTo" className="hos-label">Referred to</label>
                    <input id="edit-referredTo" name="referredTo" defaultValue={referral.referredTo} className="hos-field mb-2" />
                    <label htmlFor="edit-referring" className="hos-label">Referring physician</label>
                    <input id="edit-referring" name="referringPhysician" defaultValue={referral.referringPhysician} className="hos-field mb-2" />
                    <label htmlFor="edit-reason" className="hos-label">Reason</label>
                    <input id="edit-reason" name="reason" defaultValue={referral.reason} className="hos-field mb-2" />
                    <label htmlFor="edit-urgency" className="hos-label">Urgency</label>
                    <select id="edit-urgency" name="urgency" defaultValue={referral.urgency} className="hos-field mb-2">
                      <option value="routine">Routine — within 14 days</option>
                      <option value="urgent">Urgent — within 2 days</option>
                    </select>
                    <label htmlFor="edit-target" className="hos-label">Target date</label>
                    <input id="edit-target" name="targetDate" type="date" defaultValue={referral.targetDate.toISOString().slice(0, 10)} className="hos-field mb-2" />
                    <p className="text-xs text-ink-2">Changing urgency or the referral date without setting a target date re-works the target from the urgency (routine 14 days, urgent 2 days). Every change is written to the audit log.</p>
                  </ActionForm>
                </div>
              </details>
            ) : null}
          </Card>

          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-h2">Follow-up tasks — {tasksDone} of {tasksTotal} done</h2>
              {referral.status === "open" && canUpdateTasks ? (
                <Link href={`/app/tasks/new?relatedEntityType=referral&relatedEntityId=${referral.id}`} className="text-sm font-semibold text-accent">Create follow-up task →</Link>
              ) : null}
            </div>
            {tasks.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No follow-up tasks yet — {canManage ? "create one to get this referral moving." : "a Facility Manager or Organization Admin can create one."}</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {tasks.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                    <span>
                      <Link href={`/app/tasks/${t.id}`} className="font-semibold text-ink hover:text-accent">{t.title}</Link>
                      <span className="block text-xs text-ink-2">
                        {t.assignee ? <PersonCell name={t.assignee.name} size={22} /> : "Needs an owner"} · {taskPill(t.status)}
                        {t.dueAt ? ` · due ${formatCalendarDate(t.dueAt)}` : ""}
                      </span>
                    </span>
                    {t.status !== "done" && referral.status === "open" && canUpdateTasks && (isAssignee(t.assigneeId) || isManager) ? (
                      <ActionForm action={transitionTaskAction} submitLabel="Mark done" pendingLabel="Saving…">
                        <input type="hidden" name="id" value={t.id} />
                        <input type="hidden" name="transition" value="complete" />
                      </ActionForm>
                    ) : t.status === "done" ? (
                      <span className="text-xs font-bold text-good">✓ Done</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Follow-ups ({followUps.length})</h2>
            {referral.status === "open" && canRecordFollowUp ? (
              <div className="mt-3">
                <ActionForm action={recordFollowUpAction} submitLabel="Record follow-up" pendingLabel="Recording…">
                  <input type="hidden" name="id" value={referral.id} />
                  <label htmlFor="fu-type" className="hos-label">Type</label>
                  <select id="fu-type" name="type" defaultValue={FOLLOW_UP_TYPES[0]} className="hos-field mb-2">
                    {FOLLOW_UP_TYPES.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                  <label htmlFor="fu-note" className="hos-label">Note</label>
                  <input id="fu-note" name="note" placeholder="What happened — e.g. called the office, left a message" className="hos-field mb-2" />
                  <p className="mb-2 text-xs text-ink-2">If the type is “Appointment booked”, fill in the slot below — it is recorded as the booked appointment.</p>
                  <label htmlFor="fu-specialist" className="hos-label">Specialist (appointment only)</label>
                  <input id="fu-specialist" name="specialistName" placeholder="Dr. R. Patel — Cardiology" className="hos-field mb-2" />
                  <label htmlFor="fu-when" className="hos-label">Date and time (appointment only)</label>
                  <input id="fu-when" name="scheduledAt" type="datetime-local" className="hos-field mb-2" />
                  <label htmlFor="fu-room" className="hos-label">Room (appointment only)</label>
                  <select id="fu-room" name="locationId" defaultValue="" className="hos-field mb-2">
                    <option value="">No room — free text below</option>
                    {rooms.map((room) => (
                      <option key={room.id} value={room.id}>{room.name}</option>
                    ))}
                  </select>
                  <label htmlFor="fu-duration" className="hos-label">Length (appointment only)</label>
                  <select id="fu-duration" name="durationMinutes" defaultValue="30" className="hos-field mb-2">
                    <option value="15">15 minutes</option>
                    <option value="30">30 minutes</option>
                    <option value="45">45 minutes</option>
                    <option value="60">60 minutes</option>
                  </select>
                  <label htmlFor="fu-location" className="hos-label">Location (appointment only, optional)</label>
                  <input id="fu-location" name="location" placeholder="Clinic address or room" className="hos-field mb-2" />
                </ActionForm>
              </div>
            ) : referral.status === "open" ? (
              <p className="mt-2 text-sm text-ink-2">Your role cannot record follow-ups. Reception, Clinician, Care Staff, a Facility Manager or an Organization Admin can.</p>
            ) : null}
            {appointments.length > 0 ? (
              <div className="mt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Booked appointments (as reported)</h3>
                  {referral.status === "open" && canRecordFollowUp ? (
                    <Link href={`/app/appointments/new?referralId=${referral.id}`} className="text-sm font-semibold text-accent">Book appointment in the diary →</Link>
                  ) : null}
                </div>
                <ul className="mt-2 space-y-1 text-sm">
                  {appointments.map((a) => (
                    <li key={a.id}>
                      {a.specialistName} · {formatDateTime(a.scheduledAt)}{a.location ? ` · ${a.location}` : ""} · {appointmentPill(a.status)}
                      {canSendOutbound && northviewConnection ? (
                        <span className="ml-2 inline-block align-middle">
                          <ActionForm action={requestOutboundUpdateAction} submitLabel="Send to Northview EMR (simulated)" pendingLabel="Drafting…">
                            <input type="hidden" name="connectionId" value={northviewConnection.id} />
                            <input type="hidden" name="kind" value="appointment-confirmation" />
                            <input type="hidden" name="targetType" value="appointment-reference" />
                            <input type="hidden" name="targetId" value={a.id} />
                          </ActionForm>
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-xs text-ink-2">A booked slot — as reported by the specialist’s office or the family, or booked in the diary. HealthOS does not book into any external scheduling system. Sending drafts an outbound update for approval; nothing is sent until a Facility Manager or Organization Admin approves it.</p>
              </div>
            ) : null}
            {followUps.length === 0 ? (
              <p className="mt-3 text-sm text-ink-2">No follow-ups recorded yet.</p>
            ) : (
              <div className="mt-3">
                <Timeline
                  items={followUps.map((f) => ({
                    id: f.id,
                    time: formatDateTime(f.at),
                    title: f.type,
                    detail: (
                      <>
                        {f.note}
                        <span className="block">
                          {f.recordedBy ? <PersonCell name={f.recordedBy.name} size={22} /> : "Unknown"}
                        </span>
                      </>
                    ),
                  }))}
                />
              </div>
            )}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Close this referral</h2>
            {referral.status !== "open" ? (
              <div className="mt-2">
                <p className="text-sm text-ink-2">
                  This referral is {referral.status}
                  {referral.status === "completed" && referral.completedAt ? ` — closed ${formatDateTime(referral.completedAt)}` : ""}
                  {referral.status === "cancelled" && referral.cancelReason ? ` — ${referral.cancelReason}` : ""}.
                </p>
                {canManage ? (
                  <div className="mt-3">
                    <ActionForm action={reopenReferralAction} submitLabel="Reopen this referral" pendingLabel="Reopening…">
                      <input type="hidden" name="id" value={referral.id} />
                      <label htmlFor="reopen-reason" className="hos-label">Why is it reopened?</label>
                      <input id="reopen-reason" name="reason" placeholder="e.g. the specialist asked for more information" className="hos-field mb-2" />
                    </ActionForm>
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-ink-2">Only a Facility Manager or Organization Admin can reopen it.</p>
                )}
              </div>
            ) : (
              <div className="mt-2">
                {openTasks > 0 ? (
                  <Callout tone="warn">{openTasks} of {tasksTotal} follow-up {tasksTotal === 1 ? "task is" : "tasks are"} still open — finish {openTasks === 1 ? "it" : "them"} before closing.</Callout>
                ) : followUps.length === 0 ? (
                  <Callout tone="warn">All tasks are done, but no follow-up is recorded yet — record at least one follow-up before closing.</Callout>
                ) : (
                  <Callout tone="good">Ready to close — all {tasksTotal} {tasksTotal === 1 ? "task" : "tasks"} done and {followUps.length} follow-up{followUps.length === 1 ? "" : "s"} recorded.</Callout>
                )}
                {canManage ? (
                  <div className="mt-3">
                    <ActionForm action={completeReferralAction} submitLabel="Mark referral complete" pendingLabel="Closing…">
                      <input type="hidden" name="id" value={referral.id} />
                    </ActionForm>
                    <details className="mt-3">
                      <summary className="cursor-pointer text-sm font-semibold text-accent">Cancel this referral instead</summary>
                      <div className="mt-2">
                        <ActionForm
                          action={cancelReferralAction}
                          submitLabel="Cancel referral"
                          pendingLabel="Cancelling…"
                          tone="danger"
                          confirm={{
                            title: "Cancel this referral?",
                            confirmLabel: "Cancel referral",
                            body: (
                              <p>
                                Cancelling closes the referral with the reason you entered and stops its running
                                workflow, if any. A cancelled referral can be reopened later.
                              </p>
                            ),
                          }}
                        >
                          <input type="hidden" name="id" value={referral.id} />
                          <label htmlFor="cancel-reason" className="hos-label">Why is it cancelled? (required)</label>
                          <input id="cancel-reason" name="reason" placeholder="e.g. referral withdrawn by the sender" className="hos-field mb-2" />
                        </ActionForm>
                      </div>
                    </details>
                  </div>
                ) : (
                  <p className="mt-3 text-sm text-ink-2">Only a Facility Manager or Organization Admin can close or cancel a referral.</p>
                )}
              </div>
            )}
            {workflow ? (
              <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-ink-2">
                Workflow: <Link href={`/app/workflows/${workflow.id}`} className="font-semibold text-accent">{workflow.template.name}</Link>
                {" · "}step {workflow.currentStep ?? "—"} · {workflowPill(workflow.status)}
              </p>
            ) : null}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">History — what happened, and who did it</h2>
            {timeline.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No history yet.</p>
            ) : (
              <div className="mt-3">
                <Timeline
                  items={timeline.map((e, i) => ({
                    id: `${e.kind}-${i}`,
                    time: formatDateTime(e.at),
                    title: e.label,
                    detail: e.by,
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
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Status</dt><dd>{statusPill(referral.status)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Stage entered</dt><dd>{formatDateTime(referral.stageEnteredAt)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Target date</dt><dd className="font-semibold">{formatCalendarDate(referral.targetDate)}</dd></div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">SLA</dt>
                <dd className="font-semibold">{sla.overdue ? `Overdue by ${sla.overdueByDays} ${sla.overdueByDays === 1 ? "day" : "days"}` : slaLabel(sla)}</dd>
              </div>
              <div>
                <dt className="text-ink-2">Source document</dt>
                <dd className="mt-1">{doc ? <Link href={`/app/documents/${doc.id}`} className="font-semibold text-accent">{doc.title}</Link> : "—"} · {doc?.status ?? ""}</dd>
              </div>
              <div>
                <dt className="text-ink-2">Referring clinician</dt>
                <dd className="mt-1 font-semibold"><PersonCell name={referral.referringPhysician} size={28} /></dd>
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
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Referral date</dt><dd>{formatCalendarDate(referral.referralDate)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Record created</dt><dd>{formatDateTime(referral.createdAt)}</dd></div>
              {referral.completedAt ? <div className="flex justify-between gap-4"><dt className="text-ink-2">Completed</dt><dd>{formatDateTime(referral.completedAt)}</dd></div> : null}
              {referral.cancelledAt ? <div className="flex justify-between gap-4"><dt className="text-ink-2">Cancelled</dt><dd>{formatDateTime(referral.cancelledAt)}</dd></div> : null}
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Last modified</dt><dd>{formatDateTime(referral.updatedAt)}</dd></div>
            </dl>
            <p className="mt-4 border-t border-border pt-3 text-xs text-ink-2">
              Retention: this record follows the organisation’s retention ({doc?.retentionUntil ? `source letter kept until ${formatDate(doc.retentionUntil)}` : "see the source document"}). Referral records are admin coordination, not a clinical record — the source system stays authoritative.
            </p>
            <p className="mt-2 text-sm">
              <Link href="/app/reports?module=clinic" className="font-semibold text-accent">Operational reports →</Link>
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
