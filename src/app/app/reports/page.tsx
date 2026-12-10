// Operational reporting — Phase 3 (clinic section; LTC lands in
// Phase 4). Every figure is DERIVED on read from referral / task /
// follow-up rows — no stored totals — and every figure links to the
// filtered list it came from. Period: This week / This month / All
// time (default This month). Header carries "Figures as of <Toronto
// time>". A figure with zero rows shows 0 and links to an empty
// filtered list — never a missing card.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { Timeline } from "@/components/design-system";
import { PersonCell } from "@/components/avatar";
import { formatCalendarDate, formatDateTime } from "@/lib/dates";
import { clinicReportFigures } from "@/lib/services/referrals";
import { ltcReportFigures } from "@/lib/services/observations";
import { integrationReportFigures } from "@/lib/services/integrations";
import { voiceReportFigures } from "@/lib/services/voice";

export const dynamic = "force-dynamic";

function Figure({ label, value, href, hint }: { label: string; value: string; href: string; hint?: string }) {
  return (
    <Link href={href} aria-label={`${label}: ${value}`} className="ds-card block p-4 hover:border-accent focus-visible:outline-2 focus-visible:outline-accent">
      <p className="ds-kpi-label">{label}</p>
      <p className="ds-kpi-figure mt-1 text-navy">{value}</p>
      {hint ? <p className="ds-asof mt-1">{hint}</p> : null}
      <p className="mt-2 text-sm font-semibold text-accent">See the list →</p>
    </Link>
  );
}

export default async function ReportsPage({
  searchParams,
}: {
  searchParams?: Promise<{ module?: string; period?: string }>;
}) {
  const ctx = await requireSession();
  const db = getDb();
  const params = (await searchParams) ?? {};
  const module = params.module === "ltc" ? "ltc" : "clinic";
  const period = ["week", "all"].includes(params.period ?? "") ? params.period! : "month";
  const periodLabel = period === "week" ? "This week" : period === "all" ? "All time" : "This month";
  const canRead =
    module === "ltc"
      ? hasPermission(ctx.user.roles, "observations", "read")
      : hasPermission(ctx.user.roles, "referrals", "read");
  if (!canRead) {
    return <EmptyState title="You cannot view reports" body="Your role does not allow reading referrals or observations. Ask your Organization Admin if you need access." />;
  }
  const now = new Date();
  const figures = module === "clinic" ? await clinicReportFigures(db, ctx, period, now) : null;
  const ltcFigures = module === "ltc" ? await ltcReportFigures(db, ctx, period, now) : null;
  // Shared section (Phase 5): integrations + voice figures, same
  // period, derived on read — simulated demo data, labelled as such.
  const canReadIntegrations = hasPermission(ctx.user.roles, "integrations", "read");
  const canReadVoice = hasPermission(ctx.user.roles, "voice", "read");
  const intFigures = canReadIntegrations ? await integrationReportFigures(db, ctx, period, now) : null;
  const voiceFigures = canReadVoice ? await voiceReportFigures(db, ctx, period, now) : null;

  return (
    <div>
      <PageHeader
        title="Operational reports"
        sub={`Figures as of ${formatDateTime(now)} · ${periodLabel}${(figures ?? ltcFigures)?.from ? ` · from ${formatCalendarDate((figures ?? ltcFigures)!.from!)}` : ""}`}
        action={<Link href={module === "ltc" ? "/app/ltc" : "/app/clinics"} className="text-sm font-semibold text-accent">{module === "ltc" ? "← LTC Operations" : "← Clinic Operations"}</Link>}
      />
      <div className="mb-4 flex gap-2" role="tablist" aria-label="Module">
        <Link
          href="/app/reports?module=clinic&period=month"
          aria-current={module === "clinic" ? "page" : undefined}
          className={`inline-flex min-h-12 items-center rounded-full border px-3 py-1.5 text-sm font-semibold ${module === "clinic" ? "border-accent bg-accent-tint text-accent" : "border-border bg-white text-ink"}`}
        >
          Clinic
        </Link>
        <Link
          href="/app/reports?module=ltc&period=month"
          aria-current={module === "ltc" ? "page" : undefined}
          className={`inline-flex min-h-12 items-center rounded-full border px-3 py-1.5 text-sm font-semibold ${module === "ltc" ? "border-accent bg-accent-tint text-accent" : "border-border bg-white text-ink"}`}
        >
          LTC
        </Link>
      </div>
      <div className="mb-4 flex flex-wrap gap-2" aria-label="Period">
        {([
          ["week", "This week"],
          ["month", "This month"],
          ["all", "All time"],
        ] as const).map(([value, label]) => (
          <Link
            key={value}
            href={`/app/reports?module=${module}&period=${value}`}
            aria-current={period === value ? "page" : undefined}
            className={`inline-flex min-h-12 items-center rounded-full border px-3 py-1.5 text-sm font-semibold ${period === value ? "border-accent bg-accent-tint text-accent" : "border-border bg-white text-ink"}`}
          >
            {label}
          </Link>
        ))}
      </div>

      {module === "ltc" ? (
        ltcFigures ? (
          <div className="space-y-4">
            <div className="grid gap-3 min-[600px]:grid-cols-2 min-[840px]:grid-cols-3">
              <Figure label="Observations recorded" value={String(ltcFigures.recorded)} href={`/app/ltc?period=${period}`} hint={periodLabel} />
              <Figure label="Observations reviewed" value={String(ltcFigures.reviewed)} href={`/app/ltc?status=reviewed&period=${period}`} hint={periodLabel} />
              <Figure label="Flagged awaiting review now" value={String(ltcFigures.awaitingReviewNow)} href="/app/ltc?status=needs-review" hint="Right now, all time" />
              <Figure label="Escalated observations open now" value={String(ltcFigures.escalatedOpenNow)} href="/app/ltc?attention=escalated&status=open" hint="Right now, all time" />
              <Figure label="Follow-up tasks done" value={String(ltcFigures.tasksDone)} href="/app/tasks?module=ltc&related=observation&status=done" hint="All time" />
              <Figure label="Follow-up tasks open" value={String(ltcFigures.tasksOpen)} href="/app/tasks?module=ltc&related=observation&status=notdone" hint="Open or in progress, all time" />
              <Figure
                label="% flagged reviewed on time"
                value={ltcFigures.pctFlaggedOnTime == null ? "—" : `${ltcFigures.pctFlaggedOnTime}%`}
                href={`/app/ltc?status=reviewed&period=${period}`}
                hint={ltcFigures.pctFlaggedOnTime == null ? `No flagged observations reviewed ${periodLabel.toLowerCase()}` : `Reviewed within the target (fall 4 h, other flags 1 day), ${periodLabel.toLowerCase()}`}
              />
              <Figure label="Handovers signed" value={String(ltcFigures.handoversSigned)} href={`/app/ltc/handovers?status=signed&period=${period}`} hint={periodLabel} />
              <Figure label="Handovers unsigned now" value={String(ltcFigures.handoversUnsignedNow)} href="/app/ltc/handovers?status=unsigned" hint="Shift boundaries in the last 7 days with no signed handover" />
              <Figure label="Residents needing attention now" value={String(ltcFigures.residentsNeedingAttentionNow)} href="/app/ltc?attention=needs-attention" hint="Distinct residents with an open watch or escalated observation" />
            </div>

            <Card className="p-4">
              <h2 className="text-h2">By facility</h2>
              {ltcFigures.byFacility.length === 0 ? (
                <p className="mt-2 text-sm text-ink-2">No long-term care homes with observations yet.</p>
              ) : (
                <table className="hos-responsive mt-2 w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-ink-2">
                      <th className="py-2 pr-2 font-semibold">Facility</th>
                      <th className="py-2 pr-2 font-semibold">Recorded</th>
                      <th className="py-2 pr-2 font-semibold">Reviewed</th>
                      <th className="py-2 pr-2 font-semibold">Awaiting review</th>
                      <th className="py-2 pr-2 font-semibold">Escalated open</th>
                      <th className="py-2 pr-2 font-semibold">Handovers signed</th>
                      <th className="py-2 font-semibold">Handovers unsigned</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ltcFigures.byFacility.map((f) => (
                      <tr key={f.facilityId} className="border-b border-border last:border-0">
                        <td data-label="Facility" className="py-2 pr-2 font-semibold">
                          <Link href={`/app/ltc?facility=${f.facilityId}&period=${period}`} className="text-accent">{f.facilityName}</Link>
                        </td>
                        <td data-label="Recorded" className="py-2 pr-2">{f.recorded}</td>
                        <td data-label="Reviewed" className="py-2 pr-2">{f.reviewed}</td>
                        <td data-label="Awaiting review" className="py-2 pr-2">{f.awaitingReviewNow}</td>
                        <td data-label="Escalated open" className="py-2 pr-2">{f.escalatedOpenNow}</td>
                        <td data-label="Handovers signed" className="py-2 pr-2">{f.handoversSigned}</td>
                        <td data-label="Handovers unsigned" className="py-2">{f.handoversUnsignedNow}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="mt-3 text-sm text-ink-2">Every figure is worked out from the observation, task and handover records when this page loads — nothing is stored. Closed observations are never counted as awaiting review.</p>
            </Card>
          </div>
        ) : null
      ) : figures ? (
        <div className="space-y-4">
          <div className="grid gap-3 min-[600px]:grid-cols-2 min-[840px]:grid-cols-3">
            <Figure label="Referrals received" value={String(figures.received)} href={`/app/clinics?status=all&period=${period}`} hint={periodLabel} />
            <Figure label="Referrals completed" value={String(figures.completed)} href={`/app/clinics?status=completed&period=${period}`} hint={periodLabel} />
            <Figure label="Referrals cancelled" value={String(figures.cancelled)} href={`/app/clinics?status=cancelled&period=${period}`} hint="Counted separately — never folded into completed" />
            <Figure label="Open referrals now" value={String(figures.openNow)} href="/app/clinics?status=open" hint="Right now, all time" />
            <Figure label="Overdue referrals now" value={String(figures.overdueNow)} href="/app/clinics?status=open&sla=overdue" hint="Open and past the target date" />
            <Figure
              label="% completed within SLA"
              value={figures.pctWithinSla == null ? "—" : `${figures.pctWithinSla}%`}
              href={`/app/clinics?status=completed&period=${period}`}
              hint={figures.pctWithinSla == null ? `No referrals completed ${periodLabel.toLowerCase()}` : `Completed by the target date, ${periodLabel.toLowerCase()}`}
            />
            <Figure
              label="Median days received → completed"
              value={figures.medianDays == null ? "—" : `${figures.medianDays} ${figures.medianDays === 1 ? "day" : "days"}`}
              href={`/app/clinics?status=completed&period=${period}`}
              hint={figures.medianDays == null ? `No referrals completed ${periodLabel.toLowerCase()}` : periodLabel}
            />
            <Figure label="Follow-ups recorded" value={String(figures.followUps)} href="#followups" hint={`${periodLabel} — listed below`} />
            <Figure label="Referral tasks done" value={String(figures.tasksDone)} href="/app/tasks?module=clinic&related=referral&status=done" hint="All time" />
            <Figure label="Referral tasks open" value={String(figures.tasksOpen)} href="/app/tasks?module=clinic&related=referral&status=notdone" hint="Open or in progress, all time" />
          </div>

          <Card className="p-4">
            <h2 className="text-h2">By facility</h2>
            {figures.byFacility.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No facilities with referrals yet.</p>
            ) : (
              <table className="hos-responsive mt-2 w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-ink-2">
                    <th className="py-2 pr-2 font-semibold">Facility</th>
                    <th className="py-2 pr-2 font-semibold">Received</th>
                    <th className="py-2 pr-2 font-semibold">Completed</th>
                    <th className="py-2 pr-2 font-semibold">Cancelled</th>
                    <th className="py-2 pr-2 font-semibold">Open</th>
                    <th className="py-2 font-semibold">Overdue</th>
                  </tr>
                </thead>
                <tbody>
                  {figures.byFacility.map((f) => (
                    <tr key={f.facilityId} className="border-b border-border last:border-0">
                      <td data-label="Facility" className="py-2 pr-2 font-semibold">
                        <Link href={`/app/clinics?facility=${f.facilityId}&period=${period}`} className="text-accent">{f.facilityName}</Link>
                      </td>
                      <td data-label="Received" className="py-2 pr-2">{f.received}</td>
                      <td data-label="Completed" className="py-2 pr-2">{f.completed}</td>
                      <td data-label="Cancelled" className="py-2 pr-2">{f.cancelled}</td>
                      <td data-label="Open" className="py-2 pr-2">{f.openNow}</td>
                      <td data-label="Overdue" className="py-2">{f.overdueNow}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="mt-3 text-sm text-ink-2">Every figure is worked out from the referral, task and follow-up records when this page loads — nothing is stored. Cancelled referrals are never counted as completed.</p>
          </Card>

          <Card className="p-4" id="followups">
            <h2 className="text-h2">Follow-ups recorded — {figures.followUps} ({periodLabel})</h2>
            {figures.followUpRows.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No follow-ups recorded in this period.</p>
            ) : (
              <div className="mt-3">
                <Timeline
                  items={figures.followUpRows.map((f) => ({
                    id: f.id,
                    time: formatDateTime(f.at),
                    title: (
                      <>
                        {f.type} · <Link href={`/app/clinics/referrals/${f.referralId}`} className="text-accent">{f.referenceNo}</Link>
                      </>
                    ),
                    detail: (
                      <>
                        {f.note}
                        <span className="block">
                          <PersonCell name={f.recordedByName} size={22} />
                        </span>
                      </>
                    ),
                  }))}
                />
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {(intFigures || voiceFigures) && (
        <div className="mt-6 space-y-4">
          <h2 className="text-h2">Integrations & Voice — simulated demo data</h2>
          <p className="text-sm text-ink-2">
            Figures as of {formatDateTime(now)} · {periodLabel}. Every figure counts simulated rows — no live system is connected.
          </p>
          <div className="grid gap-3 min-[600px]:grid-cols-2 min-[840px]:grid-cols-3">
            {intFigures ? (
              <>
                <Figure label="Syncs succeeded" value={String(intFigures.succeeded)} href="/app/integrations" hint={periodLabel} />
                <Figure label="Syncs failed now" value={String(intFigures.failedNow)} href="/app/inbox?kind=sync" hint="Failed or partial, with no successful retry" />
                <Figure label="Duplicate records" value={String(intFigures.duplicates)} href="/app/integrations" hint={`${periodLabel} — already applied, not re-applied`} />
                <Figure label="Outbound updates acknowledged" value={String(intFigures.outboundAcknowledged)} href="/app/integrations" hint={periodLabel} />
              </>
            ) : null}
            {voiceFigures ? (
              <>
                <Figure label="Voice calls completed" value={String(voiceFigures.completed)} href="/app/voice?status=completed" hint={periodLabel} />
                <Figure label="Voice drafts needing review now" value={String(voiceFigures.needingReview)} href="/app/inbox?kind=voice" hint="Right now, all time" />
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
