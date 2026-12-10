// Connector detail (Phase 5 Track A) — sync jobs, outbound
// approval queue, and the labelled demo control ("Simulate failure
// on next sync"). Right-side rail: system, kind, vendor, facility,
// adapter, config summary (no credentials — none exist), created
// date, retention note. ADO single toolbar: none needed here — the
// page is a detail with a right rail, not a list.
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill } from "@/components/design-system";
import { ActionForm } from "@/components/action-form";
import { formatDate, formatDateTime } from "@/lib/dates";
import { getConnectionDetail } from "@/lib/services/integrations";
import {
  approveOutboundUpdateAction,
  armSyncFailureAction,
  rejectOutboundUpdateAction,
  retrySyncJobAction,
  setConnectionEnabledAction,
  syncNowAction,
  testConnectionAction,
} from "@/lib/actions";

export const dynamic = "force-dynamic";

function statusPill(status: string) {
  if (status === "connected") return <StatusPill variant="success">Connected</StatusPill>;
  if (status === "error") return <StatusPill variant="danger">Error</StatusPill>;
  return <StatusPill variant="neutral">Disabled</StatusPill>;
}

function jobPill(status: string) {
  if (status === "succeeded") return <StatusPill variant="success">Succeeded</StatusPill>;
  if (status === "partial") return <StatusPill variant="warning">Partial</StatusPill>;
  if (status === "failed") return <StatusPill variant="danger">Failed</StatusPill>;
  return <StatusPill variant="info">{status}</StatusPill>;
}

function outboundPill(status: string) {
  if (status === "acknowledged") return <StatusPill variant="success">Acknowledged</StatusPill>;
  if (status === "pending-approval") return <StatusPill variant="warning">Waiting for approval</StatusPill>;
  if (status === "rejected") return <StatusPill variant="danger">Rejected</StatusPill>;
  if (status === "failed") return <StatusPill variant="danger">Failed</StatusPill>;
  return <StatusPill variant="info">{status}</StatusPill>;
}

function outcomeLine(counts: Record<string, number>) {
  const dups = counts.duplicate ?? 0;
  return `${counts.applied ?? 0} applied · ${counts.updated ?? 0} updated · ${dups} duplicate${dups === 1 ? "" : "s"} · ${counts.failed ?? 0} failed`;
}

export default async function ConnectionDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "integrations", "read")) {
    return <EmptyState title="You cannot view integrations" body="Your role does not allow reading integrations. Ask your Organization Admin if you need access." />;
  }
  const db = getDb();
  const { id } = await params;
  let detail;
  try {
    detail = await getConnectionDetail(db, ctx, id);
  } catch {
    notFound();
  }
  const { connection, jobs, outbound, canRun, canManage } = detail;
  const pending = outbound.filter((o) => o.status === "pending-approval");
  const history = outbound.filter((o) => o.status !== "pending-approval");
  const canApprove = hasPermission(ctx.user.roles, "integrations", "update");

  return (
    <div>
      <PageHeader
        title={connection.systemName}
        sub={`${connection.facilityName} · ${connection.systemKind === "emr" ? "Clinic (EMR)" : "LTC (Care Records)"} · Simulated — demo data only, no live connection.`}
        action={<Link href="/app/integrations" className="text-sm font-semibold text-accent">← All integrations</Link>}
      />

      <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill variant="neutral">Simulated</StatusPill>
              {statusPill(connection.status)}
              {connection.armedFailure ? <StatusPill variant="warning">Failure armed: {connection.armedFailure}</StatusPill> : null}
            </div>
            <p className="mt-3 text-sm text-ink-2">
              {connection.lastTestedAt ? `Last tested ${formatDateTime(connection.lastTestedAt)}.` : "Never tested."}{" "}
              Syncs run by hand — nothing syncs in the background.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {canRun && connection.status !== "disabled" && (
                <ActionForm action={syncNowAction} submitLabel="Sync now" pendingLabel="Syncing…">
                  <input type="hidden" name="connectionId" value={connection.id} />
                  <input type="hidden" name="kind" value="full" />
                </ActionForm>
              )}
              {canRun && (
                <ActionForm action={testConnectionAction} submitLabel="Test connection" pendingLabel="Testing…">
                  <input type="hidden" name="connectionId" value={connection.id} />
                </ActionForm>
              )}
              {canManage && (
                <ActionForm
                  action={setConnectionEnabledAction}
                  submitLabel={connection.status === "disabled" ? "Enable connection" : "Disable connection"}
                  pendingLabel="Saving…"
                >
                  <input type="hidden" name="connectionId" value={connection.id} />
                  <input type="hidden" name="enabled" value={connection.status === "disabled" ? "true" : "false"} />
                </ActionForm>
              )}
            </div>
            {connection.status === "disabled" ? (
              <p className="mt-3 text-sm text-ink-2">This connection is disabled — its “Sync now” button is gone until an Organization Admin enables it again.</p>
            ) : null}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Sync jobs</h2>
            {jobs.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No syncs yet — run “Sync now” to pull the first records.</p>
            ) : (
              <table className="hos-responsive mt-2 w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-ink-2">
                    <th className="py-2 pr-2 font-semibold">Kind</th>
                    <th className="py-2 pr-2 font-semibold">Started</th>
                    <th className="py-2 pr-2 font-semibold">Status</th>
                    <th className="py-2 pr-2 font-semibold">Outcome</th>
                    <th className="py-2 font-semibold" />
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((job) => (
                    <tr key={job.id} className="border-b border-border align-top last:border-0">
                      <td data-label="Kind" className="py-2 pr-2">
                        <Link href={`/app/integrations/${connection.id}/jobs/${job.id}`} className="font-semibold text-accent">
                          {job.kind}
                        </Link>
                      </td>
                      <td data-label="Started" className="py-2 pr-2 text-ink-2">{formatDateTime(job.startedAt)}</td>
                      <td data-label="Status" className="py-2 pr-2">{jobPill(job.status)}</td>
                      <td data-label="Outcome" className="py-2 pr-2">
                        {outcomeLine(job.counts)}
                        {job.errorSummary ? <p className="text-ink-2">{job.errorSummary}</p> : null}
                      </td>
                      <td className="py-2">
                        {job.canRetry && (
                          <ActionForm action={retrySyncJobAction} submitLabel="Retry" pendingLabel="Retrying…">
                            <input type="hidden" name="jobId" value={job.id} />
                          </ActionForm>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Outbound updates — approval queue</h2>
            <p className="mt-1 text-sm text-ink-2">
              Nothing leaves HealthOS without approval. A Facility Manager or Organization Admin approves first; the simulator then acknowledges receipt.
            </p>
            {pending.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">Nothing waiting for approval.</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {pending.map((o) => (
                  <li key={o.id} className="rounded-md border border-border p-3">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{o.kind === "appointment-confirmation" ? "Appointment confirmation" : "Handover summary"}</span>
                      {outboundPill(o.status)}
                    </p>
                    <p className="mt-1 text-sm text-ink-2">
                      Requested by {o.requestedBy?.name ?? "unknown"} · {formatDateTime(o.createdAt)}
                    </p>
                    {canApprove && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <ActionForm action={approveOutboundUpdateAction} submitLabel="Approve & send" pendingLabel="Sending…">
                          <input type="hidden" name="updateId" value={o.id} />
                        </ActionForm>
                        <ActionForm
                          action={rejectOutboundUpdateAction}
                          submitLabel="Reject"
                          pendingLabel="Rejecting…"
                          tone="danger"
                          confirm={{
                            title: "Reject this outbound update?",
                            confirmLabel: "Reject update",
                            body: (
                              <p>
                                The update will never be sent. It stays visible in the decided list with the reason
                                you entered, so the requester can see why.
                              </p>
                            ),
                          }}
                        >
                          <input type="hidden" name="updateId" value={o.id} />
                          <label className="sr-only" htmlFor={`reason-${o.id}`}>Reason for rejecting</label>
                          <input
                            id={`reason-${o.id}`}
                            name="reason"
                            placeholder="Reason (required)"
                            className="hos-field min-w-0 flex-1"
                          />
                        </ActionForm>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {history.length > 0 && (
              <>
                <h3 className="text-h3 mt-4">Sent & decided</h3>
                <ul className="mt-2 space-y-2 text-sm">
                  {history.map((o) => (
                    <li key={o.id} className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
                      <span className="font-semibold">{o.kind === "appointment-confirmation" ? "Appointment confirmation" : "Handover summary"}</span>
                      {outboundPill(o.status)}
                      <span className="text-ink-2">
                        {o.simulatorAckId ? `Ack ${o.simulatorAckId} · ` : ""}
                        {o.approvedBy?.name ? `approved by ${o.approvedBy.name} · ` : ""}
                        {o.rejectionReason ? `Rejected — ${o.rejectionReason} · ` : ""}
                        {formatDateTime(o.updatedAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>

          {canRun && (
            <Card className="p-4">
              <h2 className="text-h2">Simulate failure on next sync</h2>
              <p className="mt-1 text-sm text-ink-2">
                Labelled demo control: arms exactly one failure on the next sync only. Use it to practise the failed-sync and retry flow — no real system is involved.
              </p>
              <div className="mt-3">
                <ActionForm action={armSyncFailureAction} submitLabel="Arm failure on next sync" pendingLabel="Arming…">
                  <input type="hidden" name="connectionId" value={connection.id} />
                  <label className="mb-1 block text-sm font-semibold" htmlFor="failureKind">Failure kind</label>
                  <select
                    id="failureKind"
                    name="failureKind"
                    defaultValue="timeout"
                    className="hos-field mb-3 max-w-xs"
                  >
                    <option value="timeout">Timeout — no answer in 10 seconds</option>
                    <option value="server-error">Server error — 500</option>
                    <option value="malformed-payload">Malformed payload — one record unreadable</option>
                  </select>
                </ActionForm>
              </div>
            </Card>
          )}
        </div>

        <aside className="min-w-0 space-y-4">
          <Card className="p-4">
            <h2 className="text-h2">Connection</h2>
            <dl className="mt-2 space-y-2 text-sm">
              <div><dt className="text-ink-2">System</dt><dd className="font-semibold">{connection.systemName}</dd></div>
              <div><dt className="text-ink-2">Kind</dt><dd>{connection.systemKind === "emr" ? "EMR (FHIR-ish JSON)" : "Care Records (REST JSON)"}</dd></div>
              <div><dt className="text-ink-2">Vendor</dt><dd>{connection.vendor ?? "—"}</dd></div>
              <div><dt className="text-ink-2">Facility</dt><dd>{connection.facilityName}</dd></div>
              <div><dt className="text-ink-2">Adapter</dt><dd>Simulated adapter — ARCH §4 interface, no network</dd></div>
              <div><dt className="text-ink-2">Credentials</dt><dd>None — a simulated system needs no credentials</dd></div>
              <div><dt className="text-ink-2">Connected since</dt><dd>{formatDate(connection.createdAt)}</dd></div>
            </dl>
          </Card>
          <Card className="p-4">
            <h2 className="text-h2">Retention</h2>
            <p className="mt-2 text-sm text-ink-2">
              Synced records keep their source provenance (system, job, payload hash, time) so any record can be traced back to the sync that delivered it. Demo data only — never the authoritative clinical record.
            </p>
          </Card>
        </aside>
      </div>
    </div>
  );
}
