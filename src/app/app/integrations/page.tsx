// Integrations — simulated external systems (Phase 5 Track A).
// Two server-side simulators, no network: Northview EMR at Riverside
// Clinic, Maple Grove Care Records at Maple Grove LTC. Syncs are
// manual-only ("Sync now"); every job and record is hash-chained in
// the audit log. List with ADO single toolbar row: search + module +
// status filter, count inline.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader, Stepper } from "@/components/ui";
import { StatusPill } from "@/components/design-system";
import { ListToolbar } from "@/components/list-toolbar";
import { ActionForm } from "@/components/action-form";
import { formatDateTime } from "@/lib/dates";
import { listConnections, listFailedSyncJobs } from "@/lib/services/integrations";
import { syncNowAction, testConnectionAction, retrySyncJobAction } from "@/lib/actions";

export const dynamic = "force-dynamic";

function statusPill(status: string) {
  if (status === "connected") return <StatusPill variant="success">Connected</StatusPill>;
  if (status === "error") return <StatusPill variant="danger">Error</StatusPill>;
  return <StatusPill variant="neutral">Disabled</StatusPill>;
}

export default async function IntegrationsPage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string; kind?: string; status?: string }>;
}) {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "integrations", "read")) {
    return <EmptyState title="You cannot view integrations" body="Your role does not allow reading integrations. Ask your Organization Admin if you need access." />;
  }
  const db = getDb();
  const params = (await searchParams) ?? {};
  const q = (params.q ?? "").trim();
  const kindFilter = params.kind === "emr" || params.kind === "ltc" ? params.kind : "";
  const statusFilter = ["connected", "error", "disabled"].includes(params.status ?? "") ? (params.status as string) : "";
  const [rows, failedJobs] = await Promise.all([
    listConnections(db, ctx, { q, kind: kindFilter || undefined, status: statusFilter || undefined }),
    listFailedSyncJobs(db, ctx),
  ]);
  const failedByConnection = new Map(failedJobs.map((f) => [f.job.connectionId, f.job.id]));
  const filtered = q || kindFilter || statusFilter;

  return (
    <div>
      <PageHeader
        title="Integrations"
        sub="Simulated external systems — demo data only, no live connection. Syncs run by hand (“Sync now”); nothing syncs in the background and nothing is filed without a person."
      />
      <Stepper steps={["Connect", "Sync", "Review & approve"]} current={2} />
      <ListToolbar
        searchPlaceholder="Search systems by name…"
        searchValue={q}
        filters={[
          {
            name: "kind",
            label: "Module",
            value: kindFilter,
            options: [
              { value: "", label: "All modules" },
              { value: "emr", label: "Clinic (EMR)" },
              { value: "ltc", label: "LTC (Care Records)" },
            ],
          },
          {
            name: "status",
            label: "Status",
            value: statusFilter,
            options: [
              { value: "", label: "All statuses" },
              { value: "connected", label: "Connected" },
              { value: "error", label: "Error" },
              { value: "disabled", label: "Disabled" },
            ],
          },
        ]}
        count={`${rows.length} ${rows.length === 1 ? "connection" : "connections"}`}
        clearHref={filtered ? "/app/integrations" : undefined}
      />
      {rows.length === 0 ? (
        <EmptyState
          title="No connections match"
          body={filtered ? "Try clearing the search or filters." : "No simulated systems are connected yet. Ask your Organization Admin to add one."}
          action={filtered ? <Link href="/app/integrations" className="font-semibold text-accent">Clear filters</Link> : undefined}
        />
      ) : (
        <div className="space-y-3">
          {rows.map((row) => {
            const failedJobId = failedByConnection.get(row.id);
            return (
              <Card key={row.id} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2">
                      <Link href={`/app/integrations/${row.id}`} className="font-semibold text-ink hover:text-accent">
                        {row.systemName}
                      </Link>
                      <StatusPill variant="neutral">Simulated</StatusPill>
                      {statusPill(row.status)}
                      {row.armedFailure ? <StatusPill variant="warning">Failure armed: {row.armedFailure}</StatusPill> : null}
                      {row.pendingOutbound > 0 ? (
                        <StatusPill variant="warning">{row.pendingOutbound} waiting for approval</StatusPill>
                      ) : null}
                    </p>
                    <p className="mt-1 text-sm text-ink-2">
                      {row.facilityName} · {row.systemKind === "emr" ? "Clinic (EMR)" : "LTC (Care Records)"}
                      {row.lastSyncAt ? ` · Last sync ${formatDateTime(row.lastSyncAt)}` : " · Never synced"}
                    </p>
                    <p className="mt-1 text-sm">{row.lastOutcome ? row.lastOutcome : "No sync yet — run “Sync now” to pull the first records."}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {row.canRun && row.status !== "disabled" && (
                      <ActionForm action={syncNowAction} submitLabel="Sync now" pendingLabel="Syncing…">
                        <input type="hidden" name="connectionId" value={row.id} />
                        <input type="hidden" name="kind" value="full" />
                      </ActionForm>
                    )}
                    {row.canRun && (
                      <ActionForm action={testConnectionAction} submitLabel="Test connection" pendingLabel="Testing…">
                        <input type="hidden" name="connectionId" value={row.id} />
                      </ActionForm>
                    )}
                    {failedJobId && row.canRun && (
                      <ActionForm action={retrySyncJobAction} submitLabel="Retry" pendingLabel="Retrying…">
                        <input type="hidden" name="jobId" value={failedJobId} />
                      </ActionForm>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
