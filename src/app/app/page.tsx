// Organisation dashboard — Stage B redesign.
// Attention first: the next actions (overdue referrals, escalated and
// overdue tasks, observations awaiting review, handovers awaiting
// signature, voice drafts awaiting review), then the four attention
// KPIs, then upcoming appointments and recently completed work. Every
// figure is computed live from the database — never hard-coded — and
// every card links back to the list it came from (no number without
// its source). All reads go through the existing service lists, which
// enforce the caller's role and facility scope; a section the role
// cannot read is omitted, never shown as zero.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor, taskScope } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { formatCalendarDate, formatDate } from "@/lib/dates";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { KpiCard, Timeline } from "@/components/design-system";
import { slaLabel } from "@/lib/services/referrals";
import { listReferrals } from "@/lib/services/referrals";
import { listObservations } from "@/lib/services/observations";
import { listHandovers } from "@/lib/services/handovers";
import { listVoiceCallsNeedingReview } from "@/lib/services/voice";

export const dynamic = "force-dynamic";

type NextActionRow = { key: string; title: string; detail: string; href: string; cta: string };

export default async function DashboardPage() {
  const ctx = await requireSession();
  const db = getDb();
  const orgId = ctx.user.organizationId;
  const allowedFacilities = await facilityIdsFor(db, ctx);
  // Org-wide tasks (facilityId NULL) are in scope too — see taskScope.
  const scope = taskScope(ctx, allowedFacilities);
  const now = new Date();

  const [referrals, observations, handovers, voiceNeedingReview, openTasks, overdueTaskCount, overdueTasks, escalatedTasks, userCount] =
    await Promise.all([
      listReferrals(db, ctx, {}),
      listObservations(db, ctx, {}),
      listHandovers(db, ctx, {}),
      listVoiceCallsNeedingReview(db, ctx),
      db.task.count({ where: { ...scope, status: { not: "done" } } }),
      db.task.count({ where: { ...scope, status: { not: "done" }, dueAt: { lt: now } } }),
      db.task.findMany({
        where: { ...scope, status: { not: "done" }, dueAt: { lt: now } },
        orderBy: { dueAt: "asc" },
        take: 3,
        include: { facility: true },
      }),
      db.task.findMany({
        where: { ...scope, escalated: true, status: { not: "done" } },
        orderBy: { createdAt: "desc" },
        take: 3,
        include: { facility: true },
      }),
      db.user.count({ where: { organizationId: orgId } }),
    ]);

  const openReferrals = referrals.filter((r) => r.status === "open");
  const overdueReferrals = openReferrals.filter((r) => r.sla.overdue);
  const completedReferrals = referrals
    .filter((r) => r.status === "completed" && r.completedAt)
    .sort((a, b) => (b.completedAt?.getTime() ?? 0) - (a.completedAt?.getTime() ?? 0));
  const awaitingReview = observations.filter((o) => o.status === "recorded" && o.flags.length > 0);
  const escalatedObservations = awaitingReview.filter((o) => o.attentionLevel === "escalated");
  const handoversNeedingAttention = handovers.filter((h) => h.status === "compiled" || h.status === "unsigned");
  const compiledHandovers = handovers.filter((h) => h.status === "compiled" && h.id);

  const upcomingAppointments = await db.clinicAppointmentReference.findMany({
    where: {
      organizationId: orgId,
      status: "booked",
      referral: { facilityId: { in: allowedFacilities } },
    },
    orderBy: { scheduledAt: "asc" },
    take: 5,
    include: {
      referral: { select: { id: true, referenceNo: true, referredTo: true, facility: { select: { name: true } } } },
    },
  });

  const recentDoneTasks = await db.task.findMany({
    where: { ...scope, status: "done" },
    orderBy: { updatedAt: "desc" },
    take: 5,
    include: { facility: true },
  });

  // Next actions, most urgent first.
  const nextActions: NextActionRow[] = [
    ...overdueReferrals.slice(0, 3).map((r) => ({
      key: `referral-${r.id}`,
      title: `Referral ${r.referenceNo} — ${slaLabel(r.sla, now)}`,
      detail: `${r.referredTo} · ${r.facilityName} · ${r.urgency === "urgent" ? "Urgent" : "Routine"}`,
      href: `/app/clinics/referrals/${r.id}`,
      cta: "Open referral",
    })),
    ...escalatedTasks.map((t) => ({
      key: `escalated-${t.id}`,
      title: `Escalated task — ${t.title}`,
      detail: t.facility ? t.facility.name : "Organisation",
      href: `/app/tasks/${t.id}`,
      cta: "Open task",
    })),
    ...overdueTasks.slice(0, 2).map((t) => ({
      key: `overdue-${t.id}`,
      title: `Overdue task — ${t.title}`,
      detail: `Due ${t.dueAt ? formatCalendarDate(t.dueAt) : "—"} · ${t.facility ? t.facility.name : "Organisation"}`,
      href: `/app/tasks/${t.id}`,
      cta: "Open task",
    })),
    ...escalatedObservations.slice(0, 2).map((o) => ({
      key: `observation-${o.id}`,
      title: `Escalated observation — ${o.residentName}`,
      detail: `${o.facilityName} · recorded ${formatDate(o.recordedAt)} · needs manager review`,
      href: `/app/ltc/observations/${o.id}`,
      cta: "Review",
    })),
    ...compiledHandovers.slice(0, 2).map((h) => ({
      key: `handover-${h.id}`,
      title: `Handover awaiting signature — ${h.facilityName}`,
      detail: `${h.outgoingShift} → ${h.incomingShift} shift · ${formatCalendarDate(h.shiftDate)} · ${h.acknowledgedCount} of 5 items acknowledged`,
      href: `/app/ltc/handovers/${h.id}`,
      cta: "Open handover",
    })),
    ...voiceNeedingReview.slice(0, 2).map((v) => ({
      key: `voice-${v.id}`,
      title: `Voice draft awaiting review — ${v.callerName ?? "Unknown caller"}`,
      detail: `${v.facilityName ?? ""} · ${formatDate(v.startedAt)} · a person must review before anything is filed`,
      href: `/app/voice/calls/${v.id}`,
      cta: "Review draft",
    })),
  ].slice(0, 6);

  const recentlyCompleted = [
    ...completedReferrals.slice(0, 3).map((r) => ({
      id: `referral-${r.id}`,
      time: formatDate(r.completedAt),
      title: (
        <Link href={`/app/clinics/referrals/${r.id}`} className="font-semibold text-ink hover:text-accent">
          Referral {r.referenceNo} completed
        </Link>
      ),
      detail: `${r.referredTo} · ${r.facilityName}`,
      status: "success" as const,
      statusLabel: "Completed",
    })),
    ...recentDoneTasks.map((t) => ({
      id: `task-${t.id}`,
      time: formatDate(t.updatedAt),
      title: (
        <Link href={`/app/tasks/${t.id}`} className="font-semibold text-ink hover:text-accent">
          {t.title}
        </Link>
      ),
      detail: t.facility ? t.facility.name : "Organisation",
      status: "success" as const,
      statusLabel: "Done",
    })),
  ]
    .slice(0, 6);

  const canReadReferrals = hasPermission(ctx.user.roles, "referrals", "read");
  const canReadTasks = hasPermission(ctx.user.roles, "tasks", "read");
  const canReadObservations = hasPermission(ctx.user.roles, "observations", "read");
  const canReadHandovers = hasPermission(ctx.user.roles, "handovers", "read");

  return (
    <div>
      <PageHeader
        title={`Good to see you, ${ctx.user.name.split(" ")[0]}.`}
        sub="Here is what needs attention today — most urgent first."
      />

      <Card className="p-5 sm:p-6">
        <h2 className="text-h2">Needs your attention</h2>
        {nextActions.length === 0 ? (
          <EmptyState
            title="Nothing needs action right now"
            body="No overdue referrals or tasks, no observations awaiting review, and no handovers or voice drafts waiting. Check the Inbox for anything new."
            action={
              <Link href="/app/inbox" className="font-semibold text-accent">
                Open the Inbox →
              </Link>
            }
          />
        ) : (
          <>
            <ul className="mt-2 divide-y divide-border">
              {nextActions.map((a) => (
                <li key={a.key} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold text-ink">{a.title}</p>
                    <p className="text-ink-2">{a.detail}</p>
                  </div>
                  <Link
                    href={a.href}
                    className="inline-flex min-h-12 shrink-0 items-center rounded-md border border-border bg-surface px-3 py-2 text-sm font-semibold text-accent hover:bg-muted-surface"
                  >
                    {a.cta} →
                  </Link>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-sm">
              <Link href="/app/inbox" className="font-semibold text-accent">
                See everything in the Inbox →
              </Link>
            </p>
          </>
        )}
      </Card>

      <div className="hos-tablet-grid mt-5 grid grid-cols-2 gap-4 min-[1024px]:grid-cols-4">
        {canReadReferrals && (
          <KpiCard
            label="Open referrals"
            value={openReferrals.length}
            delta={overdueReferrals.length > 0 ? `${overdueReferrals.length} overdue` : "None overdue"}
            action={
              <Link href="/app/clinics" className="text-sm font-semibold text-accent">
                See referrals →
              </Link>
            }
          />
        )}
        {canReadTasks && (
          <KpiCard
            label="Open tasks"
            value={openTasks}
            delta={overdueTaskCount > 0 ? `${overdueTaskCount} overdue` : "None overdue"}
            action={
              <Link href="/app/tasks?status=notdone" className="text-sm font-semibold text-accent">
                See tasks →
              </Link>
            }
          />
        )}
        {canReadObservations && (
          <KpiCard
            label="Observations awaiting review"
            value={awaitingReview.length}
            delta={escalatedObservations.length > 0 ? `${escalatedObservations.length} escalated` : "None escalated"}
            action={
              <Link href="/app/ltc" className="text-sm font-semibold text-accent">
                See observations →
              </Link>
            }
          />
        )}
        {canReadHandovers && (
          <KpiCard
            label="Handovers needing attention"
            value={handoversNeedingAttention.length}
            delta={compiledHandovers.length > 0 ? `${compiledHandovers.length} awaiting signature` : "None awaiting signature"}
            action={
              <Link href="/app/ltc/handovers" className="text-sm font-semibold text-accent">
                See handovers →
              </Link>
            }
          />
        )}
      </div>

      <div className="mt-5 grid gap-5 min-[768px]:grid-cols-2">
        <Card className="p-4">
          <h2 className="text-h2">Upcoming appointments</h2>
          {upcomingAppointments.length === 0 ? (
            <p className="mt-2 text-sm text-ink-2">
              No appointments booked. Appointments are recorded on the referral they belong to — HealthOS never
              books into another system.
            </p>
          ) : (
            <ul className="mt-2 divide-y divide-border">
              {upcomingAppointments.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold text-ink">
                      {formatDate(a.scheduledAt)} · {a.specialistName}
                    </p>
                    <p className="text-ink-2">
                      {a.referral.referenceNo} · {a.referral.referredTo} · {a.referral.facility.name}
                      {a.location ? ` · ${a.location}` : ""}
                    </p>
                  </div>
                  <Link
                    href={`/app/clinics/referrals/${a.referral.id}`}
                    className="shrink-0 font-semibold text-accent"
                  >
                    Open referral →
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-sm">
            <Link href="/app/clinics" className="font-semibold text-accent">
              See all referrals →
            </Link>
          </p>
        </Card>

        <Card className="p-4">
          <h2 className="text-h2">Recently completed</h2>
          {recentlyCompleted.length === 0 ? (
            <p className="mt-2 text-sm text-ink-2">Nothing completed yet.</p>
          ) : (
            <Timeline items={recentlyCompleted} />
          )}
          <p className="mt-3 text-sm">
            <Link href="/app/tasks?status=done" className="font-semibold text-accent">
              See completed tasks →
            </Link>
            {hasPermission(ctx.user.roles, "audit", "read") && (
              <>
                {" · "}
                <Link href="/app/audit" className="font-semibold text-accent">
                  Review the audit log →
                </Link>
              </>
            )}
          </p>
        </Card>
      </div>

      <p className="mt-4 text-sm text-ink-2">
        {userCount} {userCount === 1 ? "person" : "people"} in your organisation ·{" "}
        {canReadReferrals ? (
          <Link href="/app/reports" className="font-semibold text-accent">
            Reports →
          </Link>
        ) : (
          <Link href="/app/tasks" className="font-semibold text-accent">
            Tasks →
          </Link>
        )}
      </p>
    </div>
  );
}
