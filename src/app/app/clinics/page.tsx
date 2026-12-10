// Clinic Operations — Phase 3. The referral list IS this route:
// one toolbar row (search + status + SLA + facility + period, count
// inline — ADO pattern, no stacked chips, no stats strip), one row per
// referral with waiting time, SLA state and live task counts
// (total − done, never hardcoded — QA Phase 0 M1). Rows link to the
// referral detail page. Operational figures live on /app/reports, not
// here.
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
import { listReferrals, processSlaBreaches, slaLabel } from "@/lib/services/referrals";
import { stepLabel } from "@/lib/services/workflows";

export const dynamic = "force-dynamic";

function statusPill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  if (status === "cancelled") return <StatusPill variant="neutral">Cancelled</StatusPill>;
  return <StatusPill variant="info">Open</StatusPill>;
}

export default async function ClinicsPage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string; status?: string; sla?: string; facility?: string; period?: string; hasFollowUps?: string }>;
}) {
  const ctx = await requireSession();
  const db = getDb();
  const params = (await searchParams) ?? {};
  const q = (params.q ?? "").trim();
  const status = ["open", "completed", "cancelled"].includes(params.status ?? "") ? params.status! : "";
  const sla = ["on-track", "overdue"].includes(params.sla ?? "") ? params.sla! : "";
  const period = ["week", "month"].includes(params.period ?? "") ? params.period! : "";
  const hasFollowUps = params.hasFollowUps === "1";
  const allowed = await facilityIdsFor(db, ctx);
  const facilityFilter = params.facility && allowed.includes(params.facility) ? params.facility : "";
  const facilities = await db.facility.findMany({
    where: { organizationId: ctx.user.organizationId, id: { in: allowed }, kind: "clinic" },
    orderBy: { name: "asc" },
  });
  const canManage = hasPermission(ctx.user.roles, "referrals", "create");
  // SLA breach processing runs when a manager/admin views the list
  // (no background worker in the always-free build); deduplicated by
  // the referral.sla-breach audit event, so it notifies once.
  if (canManage) {
    try {
      await processSlaBreaches(db, ctx);
    } catch {
      // Breach processing must never block the list itself.
    }
  }
  const referrals = await listReferrals(db, ctx, {
    q,
    status,
    sla,
    facilityId: facilityFilter || undefined,
    period: period || "all",
    hasFollowUps: hasFollowUps || undefined,
  });
  const openCount = referrals.filter((r) => r.status === "open").length;
  const filtered = q || status || sla || facilityFilter || period || hasFollowUps;
  const canRead = hasPermission(ctx.user.roles, "referrals", "read");

  if (!canRead) {
    return (
      <EmptyState
        title="You cannot view referrals"
        body="Your role does not allow reading referrals. Ask your Organization Admin if you need access."
      />
    );
  }

  return (
    <div>
      <PageHeader
        title="Clinic Operations"
        sub="Referrals, documents and clinic follow-up — for family medical clinics."
        action={<Link href="/app/reports?module=clinic" className="text-sm font-semibold text-accent">Operational reports →</Link>}
      />
      <Stepper steps={["Referral received", "Reviewed", "Follow-up done"]} current={openCount > 0 ? 2 : 1} />
      <ListToolbar
        searchPlaceholder="Search by patient, reference or specialist…"
        searchValue={q}
        filters={[
          {
            name: "status",
            label: "Status",
            value: status,
            options: [
              { value: "", label: "All statuses" },
              { value: "open", label: "Open" },
              { value: "completed", label: "Completed" },
              { value: "cancelled", label: "Cancelled" },
            ],
          },
          {
            name: "sla",
            label: "SLA",
            value: sla,
            options: [
              { value: "", label: "All SLA states" },
              { value: "on-track", label: "On track" },
              { value: "overdue", label: "Overdue" },
            ],
          },
          ...(facilities.length > 1
            ? [
                {
                  name: "facility",
                  label: "Facility",
                  value: facilityFilter,
                  options: [
                    { value: "", label: "All clinics" },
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
        count={`${referrals.length} ${referrals.length === 1 ? "referral" : "referrals"}`}
        clearHref={filtered ? "/app/clinics" : undefined}
      />

      {referrals.length === 0 ? (
        <EmptyState
          title="No referrals yet"
          body={
            filtered
              ? "Nothing matches this search or filter. Clear it to see every referral."
              : "No referrals yet — upload a referral letter and it will appear here once a Facility Manager or Organization Admin verifies it and creates the record."
          }
          action={
            filtered ? undefined : (
              <Link href="/app/documents/new" className="font-semibold text-accent">Upload a referral letter →</Link>
            )
          }
        />
      ) : (
        <Card className="p-4">
          <table className="hos-responsive w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-ink-2">
                <th className="py-2 pr-2 font-semibold">Patient</th>
                <th className="py-2 pr-2 font-semibold">Referred to</th>
                <th className="py-2 pr-2 font-semibold">Waiting</th>
                <th className="py-2 pr-2 font-semibold">SLA</th>
                <th className="py-2 pr-2 font-semibold">Tasks</th>
                <th className="py-2 font-semibold">Stage</th>
              </tr>
            </thead>
            <tbody>
              {referrals.map((r) => (
                <tr key={r.id} className="border-b border-border last:border-0">
                  <td data-label="Patient" className="py-2 pr-2">
                    <Link href={`/app/clinics/referrals/${r.id}`} className="inline-flex items-center gap-2 font-semibold text-ink hover:text-accent">
                      <Avatar name={r.patientName} size={28} />
                      <span>
                        {r.patientName}
                        {r.patientAgeYears != null ? <span className="block text-xs font-normal text-ink-2">{r.patientAgeYears} years old</span> : null}
                        <span className="block text-xs font-normal text-ink-2">{r.referenceNo}</span>
                      </span>
                    </Link>
                  </td>
                  <td data-label="Referred to" className="py-2 pr-2">
                    {r.referredTo}
                    <span className="block text-xs text-ink-2">{r.reason}</span>
                  </td>
                  <td data-label="Waiting" className="py-2 pr-2">
                    Waiting {r.sla.waitingDays} {r.sla.waitingDays === 1 ? "day" : "days"}
                    <span className="block text-xs text-ink-2">Received {formatCalendarDate(r.referralDate)}</span>
                  </td>
                  <td data-label="SLA" className="py-2 pr-2">
                    <StatusPill variant={r.sla.overdue ? "danger" : "success"}>{slaLabel(r.sla)}</StatusPill>
                    <span className="block text-xs text-ink-2">Target {formatCalendarDate(r.targetDate)}</span>
                  </td>
                  <td data-label="Tasks" className="py-2 pr-2">
                    {r.tasksDone} of {r.tasksTotal} done
                    {r.followUps > 0 ? <span className="block text-xs text-ink-2">{r.followUps} follow-up{r.followUps === 1 ? "" : "s"}</span> : null}
                  </td>
                  <td data-label="Stage" className="py-2">
                    {statusPill(r.status)}
                    <span className="block text-xs text-ink-2">
                      {r.status === "open" ? (r.workflowStep ? stepLabel(r.workflowStep) : "Received") : r.status === "completed" ? "Closed" : "Cancelled"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-sm text-ink-2">
            Waiting time and SLA state are worked out when the page loads — nothing here is stored. Target: routine referrals within 14 days, urgent within 2 days.
          </p>
        </Card>
      )}
    </div>
  );
}
