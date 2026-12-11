// Voice — call log (Phase 5 Track B). Simulated calls only: every
// row carries the "Simulated" tag and no real call is ever placed.
// List with ADO single toolbar row: search caller/number + direction
// + status + facility filter, count inline. Rows link to the call
// detail; unreviewed drafts are flagged for human review.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill } from "@/components/design-system";
import { ListToolbar } from "@/components/list-toolbar";
import { formatDateTime } from "@/lib/dates";
import { listVoiceCalls } from "@/lib/services/voice";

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

function durationLabel(seconds: number | null) {
  if (seconds === null || seconds === undefined) return "—";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export default async function VoicePage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string; direction?: string; status?: string; facility?: string }>;
}) {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "voice", "read")) {
    return <EmptyState title="You cannot view Voice" body="Your role does not allow reading voice calls. Ask your Organization Admin if you need access." />;
  }
  const db = getDb();
  const allowed = await facilityIdsFor(db, ctx);
  const params = (await searchParams) ?? {};
  const q = (params.q ?? "").trim();
  const directionFilter = ["inbound", "outbound", "message"].includes(params.direction ?? "") ? (params.direction as string) : "";
  const statusFilter = params.status ? (params.status as string) : "";
  const facilityFilter = params.facility && allowed.includes(params.facility) ? params.facility : "";
  const [calls, facilities] = await Promise.all([
    listVoiceCalls(db, ctx, { q, direction: directionFilter || undefined, status: statusFilter || undefined, facilityId: facilityFilter || undefined }),
    db.facility.findMany({ where: { organizationId: ctx.user.organizationId, id: { in: allowed } }, orderBy: { name: "asc" } }),
  ]);
  const filtered = q || directionFilter || statusFilter || facilityFilter;
  const canCreate = hasPermission(ctx.user.roles, "voice", "create");

  return (
    <div>
      <PageHeader
        title="Voice"
        sub="Calls and voice messages. Simulated rows are demo data only — no real call was placed. Real rows show their provider (Twilio). Drafts wait for a person to review them before any task is created."
        action={
          canCreate ? (
            <Link href="/app/voice/new" className="inline-flex min-h-12 items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:no-underline">
              New simulated call
            </Link>
          ) : undefined
        }
      />
      <ListToolbar
        searchPlaceholder="Search by caller or number…"
        searchValue={q}
        filters={[
          {
            name: "direction",
            label: "Direction",
            value: directionFilter,
            options: [
              { value: "", label: "All directions" },
              { value: "inbound", label: "Inbound" },
              { value: "outbound", label: "Outbound" },
              { value: "message", label: "Voice message" },
            ],
          },
          {
            name: "status",
            label: "Status",
            value: statusFilter,
            options: [
              { value: "", label: "All statuses" },
              { value: "in_progress", label: "Needs review" },
              { value: "completed", label: "Completed" },
              { value: "transferred", label: "Transferred" },
              { value: "voicemail", label: "Voicemail" },
              { value: "no_answer", label: "No answer" },
              { value: "interrupted", label: "Interrupted" },
              { value: "rejected_after_review", label: "Rejected after review" },
            ],
          },
          ...(facilities.length > 1
            ? [
                {
                  name: "facility",
                  label: "Facility",
                  value: facilityFilter,
                  options: [
                    { value: "", label: "All facilities" },
                    ...facilities.map((f) => ({ value: f.id, label: f.name })),
                  ],
                },
              ]
            : []),
        ]}
        count={`${calls.length} ${calls.length === 1 ? "call" : "calls"}`}
        clearHref={filtered ? "/app/voice" : undefined}
      />
      {calls.length === 0 ? (
        <EmptyState
          title="No calls match"
          body={filtered ? "Try clearing the search or filters." : "No simulated calls yet — start one from “New simulated call”."}
          action={filtered ? <Link href="/app/voice" className="font-semibold text-accent">Clear filters</Link> : undefined}
        />
      ) : (
        <Card className="p-4">
          <table className="hos-responsive w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-ink-2">
                <th className="py-2 pr-2 font-semibold">Caller</th>
                <th className="py-2 pr-2 font-semibold">Direction</th>
                <th className="py-2 pr-2 font-semibold">Agent</th>
                <th className="py-2 pr-2 font-semibold">Facility</th>
                <th className="py-2 pr-2 font-semibold">Started</th>
                <th className="py-2 pr-2 font-semibold">Duration</th>
                <th className="py-2 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody>
              {calls.map((call) => (
                <tr key={call.id} className="border-b border-border last:border-0">
                  <td data-label="Caller" className="py-2 pr-2">
                    <Link href={`/app/voice/calls/${call.id}`} className="font-semibold text-accent">
                      {call.callerName ?? call.callerNumber ?? "Unknown caller"}
                    </Link>
                    {call.callerName && call.callerNumber ? <span className="block text-ink-2">{call.callerNumber}</span> : null}
                    {call.needsReview ? (
                      <span className="mt-1 inline-block"><StatusPill variant="warning">Needs review</StatusPill></span>
                    ) : null}
                  </td>
                  <td data-label="Direction" className="py-2 pr-2">{directionLabel(call.direction)}</td>
                  <td data-label="Agent" className="py-2 pr-2 text-ink-2">{call.agentName}</td>
                  <td data-label="Facility" className="py-2 pr-2 text-ink-2">{call.facilityName}</td>
                  <td data-label="Started" className="py-2 pr-2 text-ink-2">{formatDateTime(call.startedAt)}</td>
                  <td data-label="Duration" className="py-2 pr-2 text-ink-2">{durationLabel(call.durationSeconds)}</td>
                  <td data-label="Status" className="py-2">
                    <span className="flex flex-wrap items-center gap-2">
                      {statusPill(call.status)}
                      {call.simulated ? (
                        <StatusPill variant="neutral">Simulated</StatusPill>
                      ) : (
                        <StatusPill variant="info">Real · {call.providerId}</StatusPill>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
