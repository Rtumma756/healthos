// LTC Operations — Phase 4. The observation list IS this route:
// one toolbar row (search + status + attention + facility + period,
// count inline — ADO pattern, no stacked chips, no stats strip), one
// row per observation with resident, topics/flags, review state and
// live task counts (total − done, never hardcoded — QA Phase 0 M1).
// Rows link to the observation detail page. Operational figures live
// on /app/reports?module=ltc, not here. Flagged observations past
// their review target notify managers once (no background worker in
// the always-free build), when a manager/admin views this list.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader, Stepper } from "@/components/ui";
import { ListToolbar } from "@/components/list-toolbar";
import { Avatar } from "@/components/avatar";
import { StatusPill } from "@/components/design-system";
import { formatCalendarDate } from "@/lib/dates";
import { listObservations, processReviewOverdue, reviewStateLabel } from "@/lib/services/observations";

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

function waitingLabel(recordedAt: Date, now: Date): string {
  const hours = Math.floor((now.getTime() - recordedAt.getTime()) / (60 * 60 * 1000));
  if (hours < 1) return "Recorded just now";
  if (hours < 24) return `Recorded ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `Recorded ${days} ${days === 1 ? "day" : "days"} ago`;
}

export default async function LtcPage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string; status?: string; attention?: string; facility?: string; period?: string }>;
}) {
  const ctx = await requireSession();
  const db = getDb();
  const params = (await searchParams) ?? {};
  const q = (params.q ?? "").trim();
  const status = ["open", "needs-review", "reviewed", "closed"].includes(params.status ?? "") ? params.status! : "";
  const attention = ["watch", "escalated", "needs-attention"].includes(params.attention ?? "") ? params.attention! : "";
  const period = ["week", "month"].includes(params.period ?? "") ? params.period! : "";
  const allowed = await facilityIdsFor(db, ctx);
  const facilityFilter = params.facility && allowed.includes(params.facility) ? params.facility : "";
  const facilities = await db.facility.findMany({
    where: { organizationId: ctx.user.organizationId, id: { in: allowed }, kind: "ltc" },
    orderBy: { name: "asc" },
  });
  const canRead = hasPermission(ctx.user.roles, "observations", "read");
  const canRecord = hasPermission(ctx.user.roles, "observations", "create");
  const canManage = hasPermission(ctx.user.roles, "observations", "approve");
  // Review-overdue processing runs when a manager/admin views the
  // list (no background worker in the always-free build);
  // deduplicated by the observation.review-overdue audit event.
  if (canManage) {
    try {
      await processReviewOverdue(db, ctx);
    } catch {
      // Overdue processing must never block the list itself.
    }
  }
  const now = new Date();
  const observations = await listObservations(db, ctx, {
    q,
    status,
    attention,
    facilityId: facilityFilter || undefined,
    period: period || "all",
  }, now);
  const needsReviewCount = observations.filter((o) => o.status === "recorded" && o.flags.length > 0).length;
  const filtered = q || status || attention || facilityFilter || period;

  if (!canRead) {
    return (
      <EmptyState
        title="You cannot view observations"
        body="Your role does not allow reading observations. Ask your Organization Admin if you need access."
      />
    );
  }

  return (
    <div>
      <PageHeader
        title="LTC Operations"
        sub="Observations, handovers and care tasks — for long-term care homes."
        action={<Link href="/app/reports?module=ltc" className="text-sm font-semibold text-accent">Operational reports →</Link>}
      />
      <Stepper steps={["Recorded", "Reviewed", "Follow-up done"]} current={needsReviewCount > 0 ? 2 : 1} />
      <ListToolbar
        searchPlaceholder="Search by resident, room or note…"
        searchValue={q}
        filters={[
          {
            name: "status",
            label: "Status",
            value: status,
            options: [
              { value: "", label: "All statuses" },
              { value: "open", label: "Open" },
              { value: "needs-review", label: "Needs review" },
              { value: "reviewed", label: "Reviewed" },
              { value: "closed", label: "Closed" },
            ],
          },
          {
            name: "attention",
            label: "Attention",
            value: attention,
            options: [
              { value: "", label: "All attention levels" },
              { value: "needs-attention", label: "Needs attention" },
              { value: "watch", label: "Watch" },
              { value: "escalated", label: "Escalated" },
            ],
          },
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
        count={`${observations.length} ${observations.length === 1 ? "observation" : "observations"}`}
        clearHref={filtered ? "/app/ltc" : undefined}
        action={
          canRecord ? (
            <Link
              href="/app/ltc/observations/new"
              className="inline-flex min-h-10 items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark"
            >
              + Record an observation
            </Link>
          ) : undefined
        }
      />
      <p className="mb-4 text-sm">
        <Link href="/app/ltc/handovers" className="font-semibold text-accent">Shift handovers →</Link>
        <span className="text-ink-2"> · handovers are compiled per home, per shift, and signed by both sides.</span>
      </p>

      {observations.length === 0 ? (
        <EmptyState
          title="No observations yet"
          body={
            filtered
              ? "Nothing matches this search or filter. Clear it to see every observation."
              : "No observations yet — record one when a caregiver notices something about a resident."
          }
          action={
            filtered || !canRecord ? undefined : (
              <Link href="/app/ltc/observations/new" className="font-semibold text-accent">Record an observation →</Link>
            )
          }
        />
      ) : (
        <Card className="p-4">
          <table className="hos-responsive w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-ink-3">
                <th className="py-2 pr-2 font-semibold">Resident</th>
                <th className="py-2 pr-2 font-semibold">What was noticed</th>
                <th className="py-2 pr-2 font-semibold">When</th>
                <th className="py-2 pr-2 font-semibold">Review</th>
                <th className="py-2 pr-2 font-semibold">Tasks</th>
                <th className="py-2 font-semibold">Attention</th>
              </tr>
            </thead>
            <tbody>
              {observations.map((o) => (
                <tr key={o.id} className="border-b border-border last:border-0">
                  <td data-label="Resident" className="py-2 pr-2">
                    <Link href={`/app/ltc/observations/${o.id}`} className="inline-flex items-center gap-2 font-semibold text-ink hover:text-accent">
                      <Avatar name={o.residentName} size={28} />
                      <span>
                        {o.residentName}
                        {o.roomLabel ? <span className="block text-xs font-normal text-ink-2">{o.roomLabel}</span> : null}
                        <span className="block text-xs font-normal text-ink-2">{o.facilityName}</span>
                      </span>
                    </Link>
                  </td>
                  <td data-label="What was noticed" className="py-2 pr-2">
                    {o.topics.length > 0 ? o.topics.join(" · ") : "—"}
                    {o.flags.length > 0 ? <span className="block text-xs text-ink-2">Flags: {o.flags.join(", ")}</span> : null}
                    {o.note ? <span className="block text-xs text-ink-2">{o.note.length > 80 ? `${o.note.slice(0, 80)}…` : o.note}</span> : null}
                  </td>
                  <td data-label="When" className="py-2 pr-2">
                    {waitingLabel(o.recordedAt, now)}
                    <span className="block text-xs text-ink-2">{formatCalendarDate(o.recordedAt)} · by {o.recordedByName}</span>
                  </td>
                  <td data-label="Review" className="py-2 pr-2">
                    {statusPill(o.status)}
                    <span className="block text-xs text-ink-2">
                      {o.status === "recorded"
                        ? o.flags.length > 0
                          ? `${reviewStateLabel(o.review)} — a Facility Manager or Organization Admin can do this`
                          : "Waiting for review"
                        : o.reviewedByName
                          ? `Reviewed by ${o.reviewedByName}`
                          : "Reviewed"}
                    </span>
                  </td>
                  <td data-label="Tasks" className="py-2 pr-2">
                    {o.tasksDone} of {o.tasksTotal} done
                    {o.workflowStep ? <span className="block text-xs text-ink-2">{o.workflowStep}</span> : null}
                  </td>
                  <td data-label="Attention" className="py-2">
                    {attentionPill(o.attentionLevel)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-sm text-ink-2">
            Review targets are worked out when the page loads — fall-flagged observations within 4 hours, other flagged observations within 1 day. Routine observations with no flags are complete at the recorder’s confirm step and never sit in a review queue.
          </p>
        </Card>
      )}
    </div>
  );
}
