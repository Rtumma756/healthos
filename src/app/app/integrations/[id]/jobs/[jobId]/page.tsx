// Sync job detail (Phase 5 Track A) — per-record ledger, provenance,
// links to created documents/references, audit history, retry chain.
// Right-side rail: connection, facility, triggered by, duration,
// retry chain.
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill, Timeline } from "@/components/design-system";
import { ActionForm } from "@/components/action-form";
import { formatDateTime } from "@/lib/dates";
import { getSyncJobDetail } from "@/lib/services/integrations";
import { retrySyncJobAction } from "@/lib/actions";

export const dynamic = "force-dynamic";

function jobPill(status: string) {
  if (status === "succeeded") return <StatusPill variant="success">Succeeded</StatusPill>;
  if (status === "partial") return <StatusPill variant="warning">Partial</StatusPill>;
  if (status === "failed") return <StatusPill variant="danger">Failed</StatusPill>;
  return <StatusPill variant="info">{status}</StatusPill>;
}

function outcomePill(outcome: string) {
  if (outcome === "applied") return <StatusPill variant="success">Applied</StatusPill>;
  if (outcome === "updated") return <StatusPill variant="info">Updated</StatusPill>;
  if (outcome === "duplicate") return <StatusPill variant="neutral">Duplicate</StatusPill>;
  return <StatusPill variant="danger">Failed</StatusPill>;
}

function recordLink(record: { entityType: string; entityId: string | null; externalId: string }) {
  if (!record.entityId) return record.externalId;
  if (record.entityType === "document") {
    return <Link href={`/app/documents/${record.entityId}`} className="font-semibold text-accent">{record.externalId}</Link>;
  }
  return record.externalId;
}

export default async function SyncJobDetailPage({ params }: { params: Promise<{ id: string; jobId: string }> }) {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "integrations", "read")) {
    return <EmptyState title="You cannot view integrations" body="Your role does not allow reading integrations. Ask your Organization Admin if you need access." />;
  }
  const db = getDb();
  const { id, jobId } = await params;
  let detail;
  try {
    detail = await getSyncJobDetail(db, ctx, jobId);
  } catch {
    notFound();
  }
  const { job, systemName, facilityName, records, history, retriedFrom, retriedBy, canRetry } = detail;
  const counts = {
    applied: records.filter((r) => r.outcome === "applied").length,
    updated: records.filter((r) => r.outcome === "updated").length,
    duplicates: records.filter((r) => r.outcome === "duplicate").length,
    failed: records.filter((r) => r.outcome === "failed").length,
  };
  const durationMs = job.finishedAt && job.startedAt ? job.finishedAt.getTime() - job.startedAt.getTime() : null;
  const triggeredBy = history.find((h) => h.action === "sync.started")?.actor?.name ?? history[0]?.actor?.name ?? "—";

  return (
    <div>
      <PageHeader
        title={`${job.kind} sync — ${systemName}`}
        sub={`${facilityName} · Started ${formatDateTime(job.startedAt)}${job.finishedAt ? ` · Finished ${formatDateTime(job.finishedAt)}` : " · Still running"}`}
        action={<Link href={`/app/integrations/${id}`} className="text-sm font-semibold text-accent">← {systemName}</Link>}
      />

      <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              {jobPill(job.status)}
              <StatusPill variant="neutral">Simulated</StatusPill>
            </div>
            <p className="mt-3 text-sm">
              {job.recordsProcessed} records · {counts.applied} applied · {counts.updated} updated · {counts.duplicates} duplicate{counts.duplicates === 1 ? "" : "s"} · {counts.failed} failed
            </p>
            {job.errorSummary ? <p className="mt-1 text-sm text-ink-2">{job.errorSummary}</p> : null}
            <div className="mt-3 flex flex-wrap gap-2">
              {canRetry && (
                <ActionForm action={retrySyncJobAction} submitLabel="Retry this sync" pendingLabel="Retrying…">
                  <input type="hidden" name="jobId" value={job.id} />
                </ActionForm>
              )}
              <Link
                href={`/app/tasks/new?relatedEntityType=sync-job&relatedEntityId=${job.id}`}
                className="inline-flex min-h-12 items-center rounded-md border border-border bg-white px-4 py-2 text-sm font-semibold text-ink hover:no-underline"
              >
                Create follow-up task
              </Link>
            </div>
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Records</h2>
            {records.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">
                No records were read — this sync failed before any record arrived, so nothing changed.
              </p>
            ) : (
              <table className="hos-responsive mt-2 w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-ink-2">
                    <th className="py-2 pr-2 font-semibold">Record</th>
                    <th className="py-2 pr-2 font-semibold">Type</th>
                    <th className="py-2 pr-2 font-semibold">Outcome</th>
                    <th className="py-2 font-semibold">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {records.map((record) => (
                    <tr key={record.id} className="border-b border-border align-top last:border-0">
                      <td data-label="Record" className="py-2 pr-2">{recordLink(record)}</td>
                      <td data-label="Type" className="py-2 pr-2 text-ink-2">{record.entityType}</td>
                      <td data-label="Outcome" className="py-2 pr-2">{outcomePill(record.outcome)}</td>
                      <td data-label="Detail" className="py-2 text-ink-2">
                        {record.errorDetail ?? (record.outcome === "duplicate" ? "Same payload as before — not re-applied." : "—")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">History</h2>
            {history.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No audit events for this job.</p>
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
            <h2 className="text-h2">Provenance</h2>
            <dl className="mt-2 space-y-2 text-sm">
              <div><dt className="text-ink-2">Source system</dt><dd className="font-semibold">{systemName}</dd></div>
              <div><dt className="text-ink-2">Job</dt><dd className="break-all">{job.id}</dd></div>
              <div><dt className="text-ink-2">Facility</dt><dd>{facilityName}</dd></div>
              <div><dt className="text-ink-2">Triggered by</dt><dd>{triggeredBy}</dd></div>
              <div><dt className="text-ink-2">Duration</dt><dd>{durationMs === null ? "—" : `${(durationMs / 1000).toFixed(1)} seconds`}</dd></div>
              <div>
                <dt className="text-ink-2">Retry chain</dt>
                <dd>
                  {retriedFrom ? (
                    <>Retry of <Link href={`/app/integrations/${id}/jobs/${retriedFrom}`} className="font-semibold text-accent">the earlier job</Link></>
                  ) : retriedBy ? (
                    <>Retried by <Link href={`/app/integrations/${id}/jobs/${retriedBy.id}`} className="font-semibold text-accent">a later job</Link> {jobPill(retriedBy.status)}</>
                  ) : (
                    "First attempt — not a retry"
                  )}
                </dd>
              </div>
            </dl>
          </Card>
        </aside>
      </div>
    </div>
  );
}
