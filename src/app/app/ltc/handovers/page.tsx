// Shift handovers — Phase 4, design pack screen 05 with real data.
// One toolbar row (facility + status + period, count inline — ADO
// pattern, no stacked chips, no stats strip), one row per shift
// boundary. A boundary with no compiled handover in the last 7 days
// appears as an "Unsigned — no handover compiled" row (derived from
// the shift calendar, spec §2.5). Rows link to the handover detail.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ListToolbar } from "@/components/list-toolbar";
import { StatusPill } from "@/components/design-system";
import { formatDate, formatDateTime } from "@/lib/dates";
import { listHandovers } from "@/lib/services/handovers";

export const dynamic = "force-dynamic";

function statusPill(status: string) {
  if (status === "signed") return <StatusPill variant="success">Signed</StatusPill>;
  if (status === "compiled") return <StatusPill variant="info">Compiled</StatusPill>;
  if (status === "draft") return <StatusPill variant="neutral">Draft</StatusPill>;
  return <StatusPill variant="danger">Not signed yet</StatusPill>;
}

export default async function HandoversPage({
  searchParams,
}: {
  searchParams?: Promise<{ facility?: string; status?: string; period?: string }>;
}) {
  const ctx = await requireSession();
  const db = getDb();
  const params = (await searchParams) ?? {};
  const status = ["draft", "compiled", "signed", "unsigned"].includes(params.status ?? "") ? params.status! : "";
  const period = ["week", "month"].includes(params.period ?? "") ? params.period! : "";
  const allowed = await facilityIdsFor(db, ctx);
  const facilityFilter = params.facility && allowed.includes(params.facility) ? params.facility : "";
  const facilities = await db.facility.findMany({
    where: { organizationId: ctx.user.organizationId, id: { in: allowed }, kind: "ltc" },
    orderBy: { name: "asc" },
  });
  const canRead = hasPermission(ctx.user.roles, "handovers", "read");
  const canCompile = hasPermission(ctx.user.roles, "handovers", "create");
  const handovers = await listHandovers(db, ctx, {
    facilityId: facilityFilter || undefined,
    status,
    period: period || "all",
  });
  const filtered = status || facilityFilter || period;

  if (!canRead) {
    return (
      <EmptyState
        title="You cannot view handovers"
        body="Your role does not allow reading handovers. Ask your Organization Admin if you need access."
      />
    );
  }

  return (
    <div>
      <PageHeader
        title="Shift handovers"
        sub="One handover per home, per shift — compiled from the day's observations, acknowledged item by item, signed by both sides, then locked."
        action={<Link href="/app/ltc" className="text-sm font-semibold text-accent">← LTC Operations</Link>}
      />
      <ListToolbar
        searchPlaceholder="Search handovers…"
        searchValue=""
        filters={[
          ...(facilities.length > 1
            ? [
                {
                  name: "facility",
                  label: "Facility",
                  value: facilityFilter,
                  options: [
                    { value: "", label: "All homes" },
                    ...facilities.map((f) => ({ value: f.id, label: f.name })),
                  ],
                },
              ]
            : []),
          {
            name: "status",
            label: "Status",
            value: status,
            options: [
              { value: "", label: "All statuses" },
              { value: "draft", label: "Draft" },
              { value: "compiled", label: "Compiled" },
              { value: "signed", label: "Signed" },
              { value: "unsigned", label: "Not signed yet" },
            ],
          },
          {
            name: "period",
            label: "Period",
            value: period,
            options: [
              { value: "", label: "All time" },
              { value: "week", label: "This week" },
              { value: "month", label: "This month" },
            ],
          },
        ]}
        count={`${handovers.length} ${handovers.length === 1 ? "handover" : "handovers"}`}
        clearHref={filtered ? "/app/ltc/handovers" : undefined}
        action={
          canCompile ? (
            <Link
              href="/app/ltc/handovers/new"
              className="inline-flex min-h-11 items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark"
            >
              + Compile a handover
            </Link>
          ) : undefined
        }
      />

      {handovers.length === 0 ? (
        <EmptyState
          title="No handovers yet"
          body={
            filtered
              ? "Nothing matches this filter. Clear it to see every handover."
              : "No handovers compiled yet — a Facility Manager or Organization Admin compiles one for each shift boundary."
          }
        />
      ) : (
        <Card className="p-4">
          <table className="hos-responsive w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-ink-3">
                <th className="py-2 pr-2 font-semibold">Boundary</th>
                <th className="py-2 pr-2 font-semibold">Shift</th>
                <th className="py-2 pr-2 font-semibold">Status</th>
                <th className="py-2 pr-2 font-semibold">Escalations</th>
                <th className="py-2 font-semibold">Carried-over tasks</th>
              </tr>
            </thead>
            <tbody>
              {handovers.map((h) => (
                <tr key={`${h.facilityId}-${h.shiftDate.toISOString()}-${h.outgoingShift}`} className="border-b border-border last:border-0">
                  <td data-label="Boundary" className="py-2 pr-2">
                    {h.id ? (
                      <Link href={`/app/ltc/handovers/${h.id}`} className="font-semibold text-ink hover:text-accent">
                        {h.facilityName} · {formatDate(h.shiftDate)}
                      </Link>
                    ) : (
                      <span className="font-semibold">{h.facilityName} · {formatDate(h.shiftDate)}</span>
                    )}
                    <span className="block text-xs text-ink-2">Boundary {formatDateTime(h.boundaryAt)}</span>
                  </td>
                  <td data-label="Shift" className="py-2 pr-2">
                    {h.outgoingShift} → {h.incomingShift}
                  </td>
                  <td data-label="Status" className="py-2 pr-2">
                    {statusPill(h.status)}
                    <span className="block text-xs text-ink-2">
                      {h.status === "signed"
                        ? "Signed by both sides — locked"
                        : h.status === "compiled"
                          ? `${h.acknowledgedCount} of 5 items acknowledged`
                          : h.derived
                            ? "No handover compiled for this boundary"
                            : "Draft — not compiled yet"}
                    </span>
                  </td>
                  <td data-label="Escalations" className="py-2 pr-2">{h.derived ? "—" : h.escalationsCount}</td>
                  <td data-label="Carried-over tasks" className="py-2">{h.derived ? "—" : h.carriedTasksCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-sm text-ink-2">
            Shifts run 7:00 a.m.–7:00 p.m. / 7:00 p.m.–7:00 a.m. A boundary with no compiled handover in the last 7 days is listed as not signed — it counts as unsigned in the reports.
          </p>
        </Card>
      )}
    </div>
  );
}
