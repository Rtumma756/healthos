// Handover detail — Phase 4, design pack screen 05 with real data.
// Header: home, date, boundary time, outgoing → incoming, status.
// Left: who is handing over, "Today in one line" (all derived live),
// Escalations (read first), Residents needing attention, Tasks
// carried over, Acknowledge card (the 5 items, each showing who
// acknowledged it and when once done), Sign buttons. Right rail /
// Supervisor view tab: per-home signed state across the
// supervisor's facilities, open escalations (group), staff coverage
// (derived from compiled handovers only — never estimated).
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill, Timeline } from "@/components/design-system";
import { taskPill } from "@/components/task-pill";
import { Avatar, PersonCell } from "@/components/avatar";
import { formatCalendarDate, formatDateTime } from "@/lib/dates";
import { ActionForm } from "@/components/action-form";
import {
  acknowledgeHandoverItemAction,
  recordHandoverCorrectionAction,
  requestOutboundUpdateAction,
  signHandoverIncomingAction,
  signHandoverOutgoingAction,
} from "@/lib/actions";
import { getHandoverDetail, handoverSupervisorView, HANDOVER_ITEMS } from "@/lib/services/handovers";
import { listResidents, OBSERVATION_FLAGS, OBSERVATION_TOPICS } from "@/lib/services/observations";
import { getEntityAuditEvents } from "@/lib/services/audit-history";

export const dynamic = "force-dynamic";

function statusPill(status: string) {
  if (status === "signed") return <StatusPill variant="success">Signed</StatusPill>;
  if (status === "compiled") return <StatusPill variant="info">Compiled</StatusPill>;
  return <StatusPill variant="neutral">Draft</StatusPill>;
}

function attentionPill(level: string) {
  if (level === "escalated") return <StatusPill variant="danger">Escalated</StatusPill>;
  if (level === "watch") return <StatusPill variant="warning">Watch</StatusPill>;
  return <StatusPill variant="neutral">Routine</StatusPill>;
}

function observationPill(status: string) {
  if (status === "closed") return <StatusPill variant="success">Closed</StatusPill>;
  if (status === "reviewed") return <StatusPill variant="info">Reviewed</StatusPill>;
  return <StatusPill variant="warning">Needs review</StatusPill>;
}

export default async function HandoverDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireSession();
  const db = getDb();
  const { id } = await params;
  let detail;
  try {
    detail = await getHandoverDetail(db, ctx, id);
  } catch {
    return <EmptyState title="You cannot view this handover" body="This handover belongs to another organisation or a facility you do not have access to." />;
  }
  if (!detail) notFound();
  const { handover, items, ackByItem, escalations, attentionResidents, carriedTasks, recordedThisShift, canCompile, canAcknowledge, canSignOutgoing, canSignIncoming, allAcknowledged, outgoingSigned } = detail;
  const history = await getEntityAuditEvents(db, ctx, "LtcShiftHandover", handover.id);
  const supervisor = await handoverSupervisorView(db, ctx);
  const residents = await listResidents(db, ctx, handover.facilityId);
  const facility = handover.facility;
  const isSigned = handover.status === "signed";
  // Phase 5: the Maple Grove Care Records connection at this home,
  // for sending a signed handover to the simulated care-records
  // system (approval happens on the connector detail page — this
  // only drafts the update; unsigned handovers can never be sent).
  const mgcrConnection = isSigned
    ? await db.integrationConnection.findFirst({
        where: { organizationId: ctx.user.organizationId, facilityId: handover.facilityId, externalSystem: { name: "Maple Grove Care Records (simulated)" } },
        select: { id: true },
      })
    : null;
  const canSendOutbound = hasPermission(ctx.user.roles, "integrations", "update") && !!mgcrConnection;
  const isCompiled = handover.status === "compiled";

  return (
    <div>
      <PageHeader
        title={`Shift handover — ${facility?.name ?? "—"}`}
        sub={`${formatCalendarDate(handover.shiftDate)} · ${handover.outgoingShift} → ${handover.incomingShift} · boundary ${formatDateTime(handover.boundaryAt)}`}
        action={<Link href="/app/ltc/handovers" className="text-sm font-semibold text-accent">← All handovers</Link>}
      />

      <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              {statusPill(handover.status)}
              {isSigned ? <StatusPill variant="success">Locked — cannot be changed</StatusPill> : null}
            </div>
            <dl className="mt-3 space-y-2 text-sm">
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Compiled by</dt><dd className="font-semibold">{handover.compiledBy ? <PersonCell name={handover.compiledBy.name} size={28} /> : "—"}{handover.compiledAt ? ` · ${formatDateTime(handover.compiledAt)}` : ""}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Outgoing signature</dt><dd className="font-semibold">{handover.outgoingSignedBy ? <PersonCell name={handover.outgoingSignedBy.name} size={28} /> : "Not signed yet"}{handover.outgoingSignedAt ? ` · ${formatDateTime(handover.outgoingSignedAt)}` : ""}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Incoming signature</dt><dd className="font-semibold">{handover.incomingSignedBy ? <PersonCell name={handover.incomingSignedBy.name} size={28} /> : "Not signed yet"}{handover.incomingSignedAt ? ` · ${formatDateTime(handover.incomingSignedAt)}` : ""}</dd></div>
              {handover.supervisorNote ? <div><dt className="text-ink-2">Note for the incoming shift</dt><dd className="mt-1">{handover.supervisorNote}</dd></div> : null}
            </dl>
            {isSigned && canSendOutbound && mgcrConnection ? (
              <div className="mt-3 border-t border-border pt-3">
                <ActionForm action={requestOutboundUpdateAction} submitLabel="Send to Maple Grove Care Records (simulated)" pendingLabel="Drafting…">
                  <input type="hidden" name="connectionId" value={mgcrConnection.id} />
                  <input type="hidden" name="kind" value="handover-summary" />
                  <input type="hidden" name="targetType" value="handover" />
                  <input type="hidden" name="targetId" value={handover.id} />
                </ActionForm>
                <p className="mt-2 text-xs text-ink-2">Drafts an outbound update for approval — nothing is sent until a Facility Manager or Organization Admin approves it on the connector page.</p>
              </div>
            ) : null}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Today in one line</h2>
            <p className="mt-2 text-sm">
              {recordedThisShift} {recordedThisShift === 1 ? "observation" : "observations"} recorded this shift · {escalations.length} open {escalations.length === 1 ? "escalation" : "escalations"} · {carriedTasks.length} {carriedTasks.length === 1 ? "task" : "tasks"} carried over · {attentionResidents.length} {attentionResidents.length === 1 ? "resident" : "residents"} needing attention.
            </p>
            <p className="mt-1 text-xs text-ink-2">Worked out when this page loads — nothing here is stored.</p>
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Escalations — read these first</h2>
            {escalations.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No open escalations at this home.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {escalations.map((o) => (
                  <li key={o.id} className="rounded-lg border border-border p-3 text-sm">
                    <Link href={`/app/ltc/observations/${o.id}`} className="font-semibold text-ink hover:text-accent">
                      {o.residentReference.displayName}{o.residentReference.roomLabel ? ` (${o.residentReference.roomLabel})` : ""}
                    </Link>
                    <span className="block text-xs text-ink-2">
                      {o.flags.join(", ") || "flagged"} · recorded {formatDateTime(o.recordedAt)} · {observationPill(o.status)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Residents needing attention</h2>
            {attentionResidents.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No residents need attention at this home right now.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {attentionResidents.map((o) => (
                  <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                    <span>
                      <Link href={`/app/ltc/observations/${o.id}`} className="font-semibold text-ink hover:text-accent">
                        {o.residentReference.displayName}{o.residentReference.roomLabel ? ` (${o.residentReference.roomLabel})` : ""}
                      </Link>
                      <span className="block text-xs text-ink-2">
                        {attentionPill(o.attentionLevel)} · {o.topics.join(" · ") || "—"} · {o.flags.join(", ") || "no flags"}
                      </span>
                    </span>
                    <Avatar name={o.residentReference.displayName} size={28} />
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Tasks carried over to {handover.incomingShift} shift</h2>
            {carriedTasks.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No open tasks carry over to the next shift.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {carriedTasks.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                    <span>
                      <Link href={`/app/tasks/${t.id}`} className="font-semibold text-ink hover:text-accent">{t.title}</Link>
                      <span className="block text-xs text-ink-2">
                        {t.assignee ? <PersonCell name={t.assignee.name} size={22} /> : "Needs an owner"} · {taskPill(t.status)}
                        {t.dueAt ? ` · due ${formatCalendarDate(t.dueAt)}` : ""}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-xs text-ink-2">These are the same task rows as in the Tasks list — accepting them here does not create new tasks.</p>
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Acknowledge — incoming team</h2>
            {items.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">
                Nothing to acknowledge yet — {canCompile ? "compile this handover first." : "a Facility Manager or Organization Admin compiles it first."}
              </p>
            ) : (
              <ol className="mt-3 space-y-3">
                {items.map((item) => {
                  const ack = ackByItem.get(item.itemKey);
                  return (
                    <li key={item.id} className="rounded-lg border border-border p-3 text-sm">
                      <p className="font-semibold">{item.title}</p>
                      <p className="text-ink-2">{item.detail}</p>
                      {ack ? (
                        <p className="mt-1 text-xs font-semibold text-good">
                          ✓ Acknowledged by {ack.acknowledgedBy?.name ?? "someone"} · {formatDateTime(ack.acknowledgedAt)}
                        </p>
                      ) : isCompiled && canAcknowledge ? (
                        <div className="mt-2">
                          <ActionForm action={acknowledgeHandoverItemAction} submitLabel="I read this" pendingLabel="Saving…">
                            <input type="hidden" name="id" value={handover.id} />
                            <input type="hidden" name="itemKey" value={item.itemKey} />
                          </ActionForm>
                        </div>
                      ) : (
                        <p className="mt-1 text-xs text-ink-2">Not acknowledged yet.</p>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
            <p className="mt-3 text-xs text-ink-2">Each item is acknowledged separately — one acknowledgement per item, with who and when. Different items may be acknowledged by different incoming staff.</p>
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Sign-off</h2>
            {isSigned ? (
              <p className="mt-2 text-sm text-ink-2">
                Signed by both sides — this handover is locked. A correction is recorded as a new observation below, never by changing this record.
              </p>
            ) : (
              <div className="mt-2 space-y-3">
                {!outgoingSigned ? (
                  canSignOutgoing ? (
                    <ActionForm action={signHandoverOutgoingAction} submitLabel="Sign as outgoing shift" pendingLabel="Signing…">
                      <input type="hidden" name="id" value={handover.id} />
                    </ActionForm>
                  ) : (
                    <p className="text-sm text-ink-2">The outgoing signature is for the compiler (a Facility Manager or Organization Admin) or the outgoing shift lead.</p>
                  )
                ) : (
                  <p className="text-sm">✓ Outgoing shift signed{humanSigned(handover.outgoingSignedBy?.name, handover.outgoingSignedAt)}.</p>
                )}
                {canSignIncoming ? (
                  allAcknowledged && outgoingSigned ? (
                    <ActionForm action={signHandoverIncomingAction} submitLabel="Sign as incoming shift" pendingLabel="Signing…">
                      <input type="hidden" name="id" value={handover.id} />
                    </ActionForm>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="inline-flex min-h-11 cursor-not-allowed items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white opacity-50"
                    >
                      Sign as incoming shift
                    </button>
                  )
                ) : (
                  <p className="text-sm text-ink-2">The incoming signature is for the incoming shift — Care Staff, a Clinician, a Facility Manager or an Organization Admin.</p>
                )}
                {!allAcknowledged && isCompiled ? (
                  <p className="text-sm text-ink-2">The incoming signature stays disabled until all 5 items are acknowledged — {items.length - ackByItem.size} still to go.</p>
                ) : null}
                {!outgoingSigned && isCompiled ? (
                  <p className="text-sm text-ink-2">The incoming signature comes after the outgoing one.</p>
                ) : null}
              </div>
            )}
            {isSigned ? (
              <details className="mt-4 border-t border-border pt-3">
                <summary className="cursor-pointer text-sm font-semibold text-accent">Record a correction (new observation)</summary>
                <div className="mt-3">
                  <ActionForm action={recordHandoverCorrectionAction} submitLabel="Record correction" pendingLabel="Recording…">
                    <input type="hidden" name="id" value={handover.id} />
                    <label htmlFor="corr-resident" className="hos-label">Resident</label>
                    <select id="corr-resident" name="residentReferenceId" defaultValue={residents[0]?.id ?? ""} className="hos-field mb-2">
                      {residents.map((r) => (
                        <option key={r.id} value={r.id}>{r.displayName}{r.roomLabel ? ` — ${r.roomLabel}` : ""}</option>
                      ))}
                    </select>
                    <p className="mb-1 text-xs font-semibold text-ink-2">Topics (optional)</p>
                    <div className="mb-2 flex flex-wrap gap-2">
                      {OBSERVATION_TOPICS.map((t) => (
                        <label key={t} className="hos-chip">
                          <input type="checkbox" name="topics" value={t} /> {t}
                        </label>
                      ))}
                    </div>
                    <p className="mb-1 text-xs font-semibold text-ink-2">Flags (optional)</p>
                    <div className="mb-2 flex flex-wrap gap-2">
                      {OBSERVATION_FLAGS.map((f) => (
                        <label key={f} className="hos-chip">
                          <input type="checkbox" name="flags" value={f} /> {f}
                        </label>
                      ))}
                    </div>
                    <label htmlFor="corr-note" className="hos-label">What is the correction?</label>
                    <textarea id="corr-note" name="note" rows={3} placeholder="e.g. the escalations list missed Harold Bennett's fall — see the new observation" className="hos-field mb-2" />
                  </ActionForm>
                </div>
              </details>
            ) : null}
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
                    detail: e.actor?.name ?? "System",
                  }))}
                />
              </div>
            )}
            <p className="mt-3 text-sm">
              <Link href="/app/audit" className="font-semibold text-accent">See the full audit log →</Link>
            </p>
          </Card>
        </div>

        <aside className="min-w-0 space-y-4">
          <Card className="p-4">
            <h2 className="text-h2">Supervisor view</h2>
            {supervisor.facilities.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No long-term care homes in scope.</p>
            ) : (
              <dl className="mt-3 space-y-3 text-sm">
                {supervisor.facilities.map((f) => (
                  <div key={f.facilityId} className="border-b border-border pb-3 last:border-0 last:pb-0">
                    <dt className="font-semibold">{f.facilityName}</dt>
                    <dd className="mt-1 text-ink-2">
                      Latest boundary: {f.latestBoundary ? formatDateTime(f.latestBoundary) : "—"} ·{" "}
                      {f.latestStatus === "signed" ? "Signed" : f.latestStatus === "unsigned" ? "No handover compiled" : f.latestStatus}
                      {f.latestHandoverId ? (
                        <> · <Link href={`/app/ltc/handovers/${f.latestHandoverId}`} className="font-semibold text-accent">Open →</Link></>
                      ) : null}
                    </dd>
                    <dd className="mt-1">
                      Open escalations: <Link href="/app/ltc?attention=escalated&status=open" className="font-semibold text-accent">{f.openEscalations}</Link>
                      {" · "}Signed in the last 7 days: {f.signedCount7d} · Not signed: {f.unsignedCount7d}
                    </dd>
                    {f.acknowledgedBy.length > 0 ? (
                      <dd className="mt-1 text-ink-2">
                        Acknowledged by: {f.acknowledgedBy.map((a) => `${a.name} (${formatDateTime(a.at)})`).join(", ")}
                      </dd>
                    ) : null}
                  </div>
                ))}
              </dl>
            )}
            <p className="mt-3 text-xs text-ink-2">
              These figures read the same rows as the LTC lists — the open-escalation count here equals the count on the observation list, and the signed state equals the handover list. Staff coverage is shown only where a compiled handover recorded it; it is never estimated.
            </p>
          </Card>
          <Card className="p-4">
            <h2 className="text-h2">Details</h2>
            <dl className="mt-3 space-y-3 text-sm">
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Status</dt><dd>{statusPill(handover.status)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Boundary</dt><dd>{formatDateTime(handover.boundaryAt)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Shift date</dt><dd>{formatCalendarDate(handover.shiftDate)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Compiled</dt><dd>{handover.compiledAt ? formatDateTime(handover.compiledAt) : "—"}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Items acknowledged</dt><dd className="font-semibold">{ackByItem.size} of 5</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Last modified</dt><dd>{formatDateTime(handover.updatedAt)}</dd></div>
            </dl>
            <p className="mt-4 border-t border-border pt-3 text-xs text-ink-2">
              A signed handover is immutable — the database rejects changes to it. Corrections go in as a new observation, linked in the audit log.
            </p>
          </Card>
        </aside>
      </div>
    </div>
  );
}

function humanSigned(name: string | undefined, at: Date | null): string {
  if (!name && !at) return "";
  return ` by ${name ?? "someone"}${at ? ` · ${formatDateTime(at)}` : ""}`;
}
