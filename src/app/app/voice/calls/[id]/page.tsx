// Voice call detail (Phase 5 Track B) — transcript, disclosure +
// consent card, extracted draft with Confirm/Correct/Reject (Manager
// / Admin only), transfer card with the human briefing, standardized
// summary, linked actions, history. Right-side rail: agent, phone
// number, provider (Simulated), facility, recording reference,
// retention note, people.
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { Callout, Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill, Timeline } from "@/components/design-system";
import { taskPill } from "@/components/task-pill";
import { ActionForm } from "@/components/action-form";
import { formatDateTime } from "@/lib/dates";
import { getVoiceCallDetail } from "@/lib/services/voice";
import { reviewVoiceDraftAction, transferVoiceCallAction } from "@/lib/actions";

export const dynamic = "force-dynamic";

function statusPill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  // B-2: in_progress means the call ended but its draft still waits
  // for human review — the call is transferable until reviewed.
  if (status === "in_progress") return <StatusPill variant="warning">Needs review</StatusPill>;
  if (status === "transferred") return <StatusPill variant="info">Transferred</StatusPill>;
  if (status === "voicemail") return <StatusPill variant="warning">Voicemail</StatusPill>;
  if (status === "no_answer") return <StatusPill variant="warning">No answer</StatusPill>;
  if (status === "interrupted") return <StatusPill variant="warning">Interrupted</StatusPill>;
  if (status === "rejected_after_review") return <StatusPill variant="danger">Rejected after review</StatusPill>;
  return <StatusPill variant="neutral">{status}</StatusPill>;
}

function directionLabel(direction: string) {
  if (direction === "inbound") return "Inbound";
  if (direction === "outbound") return "Outbound";
  return "Voice message";
}

/** Extracted-field review state (schema: extracted | verified |
 * corrected | rejected). Extracted is dashed in spirit — a pill
 * here, since the field list has no border treatment; the human
 * review gate is the same. */
function fieldPill(status: string) {
  if (status === "verified") return <StatusPill variant="success">Verified</StatusPill>;
  if (status === "corrected") return <StatusPill variant="info">Corrected</StatusPill>;
  if (status === "rejected") return <StatusPill variant="danger">Rejected</StatusPill>;
  return <StatusPill variant="warning">Extracted — needs review</StatusPill>;
}

const FIELD_LABELS: Record<string, string> = {
  caller_name: "Caller name",
  reason: "Reason (caller's words)",
  preferred_time: "Preferred time",
  document_requested: "Document requested",
};

export default async function VoiceCallDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "voice", "read")) {
    return <EmptyState title="You cannot view Voice" body="Your role does not allow reading voice calls. Ask your Organization Admin if you need access." />;
  }
  const db = getDb();
  const { id } = await params;
  let detail;
  try {
    detail = await getVoiceCallDetail(db, ctx, id);
  } catch {
    notFound();
  }
  const { call, outcome, linkedTasks, history, transferBriefing, canReview, canTransfer, disclosureScript } = detail;
  const summary = (outcome?.summary ?? {}) as {
    caller?: string;
    reason?: string;
    intent?: string;
    keyFacts?: string[];
    actionTaken?: string;
    actionStillNeeded?: string;
    actionOwner?: string | null;
    followUpDue?: string | null;
    clinicalContent?: boolean;
  };
  const reviewed = outcome?.reviewDecision ?? null;
  const recording = call.recordings[0] ?? null;
  const terminal = ["completed", "rejected_after_review", "transferred", "interrupted", "voicemail", "no_answer"].includes(call.status);
  const durationLabel =
    call.durationSeconds === null || call.durationSeconds === undefined
      ? "—"
      : `${Math.floor(call.durationSeconds / 60)}m ${call.durationSeconds % 60}s`;

  return (
    <div>
      <PageHeader
        title={call.callerName ?? call.callerNumber ?? "Simulated call"}
        sub={`${directionLabel(call.direction)} · ${call.facility?.name ?? "—"} · Started ${formatDateTime(call.startedAt)} · ${durationLabel}`}
        action={<Link href="/app/voice" className="text-sm font-semibold text-accent">← All calls</Link>}
      />

      <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              {statusPill(call.status)}
              {call.simulated ? (
                <StatusPill variant="neutral">Simulated</StatusPill>
              ) : (
                <StatusPill variant="info">Real · {call.providerId}</StatusPill>
              )}
              {outcome && !reviewed ? <StatusPill variant="warning">Draft needs review</StatusPill> : null}
              {reviewed ? <StatusPill variant="success">Reviewed — {reviewed}</StatusPill> : null}
            </div>
            {call.disposition ? <p className="mt-3 text-sm">{call.disposition}</p> : null}
            {summary.clinicalContent ? (
              <div className="mt-3">
                <Callout tone="warn">The draft mentions something clinical. A person must review it — nothing clinical is decided or filed by the voice system.</Callout>
              </div>
            ) : null}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Transcript</h2>
            {call.transcripts.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">
                {call.transcriptionStatus === "failed"
                  ? "Transcription failed for this call — nothing was transcribed, and a person must review it from the call log. It is never presented as transcribed."
                  : "No transcript was retained for this call — the caller refused recording, so nothing was kept."}
              </p>
            ) : (
              <ol className="mt-2 space-y-2 text-sm">
                {call.transcripts.map((turn) => (
                  <li key={turn.id} className="rounded-md border border-border p-3">
                    <p className="font-semibold">{turn.speaker === "agent" ? (call.simulated ? "Assistant (simulated)" : "Assistant") : turn.speaker === "human" ? "Person" : "Caller"}</p>
                    <p className="mt-1">{turn.text}</p>
                    <p className="mt-1 text-ink-2">Confidence {Math.round((turn.confidence ?? 0) * 100)}%</p>
                  </li>
                ))}
              </ol>
            )}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Disclosure & consent</h2>
            <p className="mt-2 text-sm text-ink-2">
              {disclosureScript.replace("{facility}", call.facility?.name ?? "the clinic").replace("{purpose}", "help you and create a follow-up task")}
            </p>
            <ul className="mt-2 space-y-1 text-sm">
              {call.consents.map((c) => (
                <li key={c.id}>
                  <span className="font-semibold">{c.consentType.replace("_", " ")}</span>: {c.value}
                  {c.evidence ? <span className="text-ink-2"> — {c.evidence}</span> : null}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-sm text-ink-2">Disclosure script version: {call.consents[0]?.disclosureVersion ?? "v1"}</p>
          </Card>

          {outcome ? (
            <Card className="p-4">
              <h2 className="text-h2">Extracted draft — human review</h2>
              <p className="mt-1 text-sm text-ink-2">
                Deterministic keyword rules only — no external language model. Nothing is filed until a Facility Manager or Organization Admin confirms it.
              </p>
              <dl className="mt-3 space-y-2 text-sm">
                {call.extractedData.map((f) => (
                  <div key={f.id}>
                    <dt className="text-ink-2">{FIELD_LABELS[f.fieldName] ?? f.fieldName}</dt>
                    <dd className="flex flex-wrap items-center gap-2 font-semibold">
                      {String(f.fieldValue)}{" "}
                      <span className="font-normal text-ink-2">({Math.round((f.confidence ?? 0) * 100)}% confident)</span>
                      {fieldPill(f.status)}
                    </dd>
                  </div>
                ))}
                <div><dt className="text-ink-2">Intent</dt><dd className="font-semibold">{outcome.intent}</dd></div>
                {outcome.reviewedBy ? (
                  <div><dt className="text-ink-2">Reviewed by</dt><dd>{outcome.reviewedBy.name}{outcome.reviewedAt ? ` · ${formatDateTime(outcome.reviewedAt)}` : ""}</dd></div>
                ) : null}
                {outcome.reviewReason ? (
                  <div><dt className="text-ink-2">Review note</dt><dd>{outcome.reviewReason}</dd></div>
                ) : null}
              </dl>
              {!reviewed && (
                <div className="mt-4 border-t border-border pt-4">
                  {canReview ? (
                    <div className="space-y-4">
                      <ActionForm action={reviewVoiceDraftAction} submitLabel="Confirm — create the follow-up task" pendingLabel="Confirming…">
                        <input type="hidden" name="callId" value={call.id} />
                        <input type="hidden" name="decision" value="confirmed" />
                      </ActionForm>
                      <ActionForm action={reviewVoiceDraftAction} submitLabel="Correct, then confirm" pendingLabel="Saving…">
                        <input type="hidden" name="callId" value={call.id} />
                        <input type="hidden" name="decision" value="corrected" />
                        <div className="mb-3 grid gap-2">
                          <label className="text-sm font-semibold" htmlFor="correction_preferred_time">Preferred time (correction)</label>
                          <input
                            id="correction_preferred_time"
                            name="correction_preferred_time"
                            defaultValue={String(call.extractedData.find((f) => f.fieldName === "preferred_time")?.fieldValue ?? "")}
                            className="hos-field"
                          />
                        </div>
                      </ActionForm>
                      <ActionForm
                        action={reviewVoiceDraftAction}
                        submitLabel="Reject draft"
                        pendingLabel="Rejecting…"
                        tone="danger"
                        confirm={{
                          title: "Reject this draft?",
                          confirmLabel: "Reject draft",
                          body: (
                            <p>
                              The extracted draft is rejected with the reason you entered. No follow-up task is
                              created and the call is closed as rejected after review.
                            </p>
                          ),
                        }}
                      >
                        <input type="hidden" name="callId" value={call.id} />
                        <input type="hidden" name="decision" value="rejected" />
                        <label className="mb-1 block text-sm font-semibold" htmlFor="reject-reason">Reason for rejecting (required)</label>
                        <input
                          id="reject-reason"
                          name="reason"
                          placeholder="Why is this draft wrong?"
                          className="hos-field mb-3"
                        />
                      </ActionForm>
                    </div>
                  ) : (
                    <p className="text-sm text-ink-2">
                      Only a Facility Manager or Organization Admin can review this draft. Your role can read the call but not confirm, correct, or reject it.
                    </p>
                  )}
                </div>
              )}
            </Card>
          ) : null}

          {transferBriefing ? (
            <Card className="p-4">
              <h2 className="text-h2">Transfer — briefing given to the person</h2>
              <dl className="mt-2 space-y-2 text-sm">
                <div><dt className="text-ink-2">Caller</dt><dd className="font-semibold">{(transferBriefing as { caller?: string }).caller ?? "—"}</dd></div>
                <div><dt className="text-ink-2">Reason</dt><dd>{(transferBriefing as { reason?: string }).reason ?? "—"}</dd></div>
                <div><dt className="text-ink-2">Facility</dt><dd>{(transferBriefing as { facility?: string }).facility ?? "—"}</dd></div>
                <div>
                  <dt className="text-ink-2">Transcript so far</dt>
                  <dd>{((transferBriefing as { transcriptSoFar?: string[] }).transcriptSoFar ?? []).map((line, i) => <p key={i}>{line}</p>)}</dd>
                </div>
              </dl>
            </Card>
          ) : null}

          {!terminal && canTransfer && (
            <Card className="p-4">
              <h2 className="text-h2">Transfer to a person</h2>
              <p className="mt-1 text-sm text-ink-2">Warm transfer hands the caller over with the briefing above; cold transfer hands over without staying on the line.</p>
              <div className="mt-3">
                <ActionForm action={transferVoiceCallAction} submitLabel="Transfer (warm)" pendingLabel="Transferring…">
                  <input type="hidden" name="callId" value={call.id} />
                  <input type="hidden" name="type" value="warm" />
                  <label className="mb-1 block text-sm font-semibold" htmlFor="transfer-target">Transfer to</label>
                  <input
                    id="transfer-target"
                    name="target"
                    placeholder="e.g. Reception desk"
                    className="hos-field mb-3"
                  />
                </ActionForm>
              </div>
            </Card>
          )}

          {summary.reason ? (
            <Card className="p-4">
              <h2 className="text-h2">Summary</h2>
              <dl className="mt-2 space-y-2 text-sm">
                <div><dt className="text-ink-2">Caller</dt><dd className="font-semibold">{summary.caller ?? "—"}</dd></div>
                <div><dt className="text-ink-2">Reason</dt><dd>{summary.reason}</dd></div>
                <div><dt className="text-ink-2">Intent</dt><dd>{summary.intent ?? outcome?.intent ?? "—"}</dd></div>
                {summary.keyFacts && summary.keyFacts.length > 0 ? (
                  <div><dt className="text-ink-2">Key facts</dt><dd>{summary.keyFacts.map((f, i) => <p key={i}>{f}</p>)}</dd></div>
                ) : null}
                <div><dt className="text-ink-2">Action taken</dt><dd>{summary.actionTaken ?? "—"}</dd></div>
                <div><dt className="text-ink-2">Action still needed</dt><dd>{summary.actionStillNeeded ?? "—"}</dd></div>
                {summary.followUpDue ? <div><dt className="text-ink-2">Follow-up due</dt><dd>{summary.followUpDue}</dd></div> : null}
              </dl>
            </Card>
          ) : null}

          <Card className="p-4">
            <h2 className="text-h2">Linked actions</h2>
            {linkedTasks.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No tasks were created from this call yet — drafts create tasks only after human review.</p>
            ) : (
              <ul className="mt-2 space-y-2 text-sm">
                {linkedTasks.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
                    <Link href={`/app/tasks/${t.id}`} className="font-semibold text-accent">{t.title}</Link>
                    {taskPill(t.status)}
                    <span className="text-ink-2">{t.assignee ? ` · ${t.assignee.name}` : ""}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-sm">
              <Link href={`/app/tasks/new?relatedEntityType=voice-call&relatedEntityId=${call.id}`} className="font-semibold text-accent">
                Create follow-up task →
              </Link>
            </p>
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">History</h2>
            {history.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No audit events for this call.</p>
            ) : (
              <div className="mt-3">
                <Timeline
                  items={history.map((event) => ({
                    id: event.id,
                    time: formatDateTime(event.createdAt),
                    title: event.action,
                    detail: event.actor?.name ?? "System",
                  }))}
                />
              </div>
            )}
          </Card>
        </div>

        <aside className="min-w-0 space-y-4">
          <Card className="p-4">
            <h2 className="text-h2">Call</h2>
            <dl className="mt-2 space-y-2 text-sm">
              <div><dt className="text-ink-2">Agent</dt><dd className="font-semibold">{call.voiceAgent?.name ?? "—"}</dd></div>
              <div><dt className="text-ink-2">Phone number</dt><dd>{call.phoneNumber?.e164Number ?? call.callerNumber ?? "—"}</dd></div>
              <div><dt className="text-ink-2">Provider</dt><dd>{call.simulated ? "Simulated — no real call, no real number" : `Real — ${call.providerId}`}</dd></div>
              <div><dt className="text-ink-2">Facility</dt><dd>{call.facility?.name ?? "—"}</dd></div>
              <div><dt className="text-ink-2">Recording</dt><dd className="break-all">{recording ? recording.storageReference : "None retained"}</dd></div>
              <div>
                <dt className="text-ink-2">Retention</dt>
                <dd>{recording?.retentionUntil ? `Kept until ${formatDateTime(recording.retentionUntil)}` : "Recording references are simulated tones, never audio — nothing to listen back to."}</dd>
              </div>
            </dl>
          </Card>
          <Card className="p-4">
            <h2 className="text-h2">People</h2>
            {call.participants && call.participants.length > 0 ? (
              <ul className="mt-2 space-y-1 text-sm">
                {call.participants.map((p) => (
                  <li key={p.id}>
                    <span className="font-semibold">{p.participantType.replace("_", " ")}</span>: {p.user?.name ?? p.displayName ?? "—"}
                    {p.leftAt ? <span className="text-ink-2"> · left {formatDateTime(p.leftAt)}</span> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-ink-2">No participants recorded for this call yet.</p>
            )}
            <p className="mt-2 text-sm text-ink-2">
              {call.simulated
                ? "Caller names and numbers in Voice are simulated demo data. "
                : "This is a real call — handle its details under the facility's privacy rules. "}
              The review queue is for a Facility Manager or Organization Admin — no draft becomes a task until one of them confirms it.
            </p>
          </Card>
        </aside>
      </div>
    </div>
  );
}
