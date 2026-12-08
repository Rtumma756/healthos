// Organisation overview — P3 home/dashboard + W1.
// Priority first (the one thing that needs action, with its action
// attached), then supporting context. Every figure is computed live
// from the database — never hard-coded copy.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor, taskScope } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, PageHeader } from "@/components/ui";
import { KpiCard, StatusPill } from "@/components/design-system";
import { PersonCell } from "@/components/avatar";
import { priorityPill, taskPill } from "@/components/task-pill";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const ctx = await requireSession();
  const db = getDb();
  const orgId = ctx.user.organizationId;
  const allowedFacilities = await facilityIdsFor(db, ctx);
  // Org-wide tasks (facilityId NULL) are in scope too — see taskScope.
  const scope = taskScope(ctx, allowedFacilities);

  const [facilityCount, openTasks, overdueTasks, escalatedTasks, userCount] = await Promise.all([
    db.facility.count({ where: { organizationId: orgId, id: { in: allowedFacilities } } }),
    db.task.count({ where: { ...scope, status: { not: "done" } } }),
    db.task.count({ where: { ...scope, status: { not: "done" }, dueAt: { lt: new Date() } } }),
    db.task.findMany({
      where: { ...scope, escalated: true, status: { not: "done" } },
      orderBy: { createdAt: "desc" },
      take: 3,
      include: { facility: true },
    }),
    db.user.count({ where: { organizationId: orgId } }),
  ]);
  const recentTasks = await db.task.findMany({
    where: scope,
    orderBy: { createdAt: "desc" },
    take: 5,
    include: { facility: true, assignee: true },
  });

  return (
    <div>
      <PageHeader
        title={`Good to see you, ${ctx.user.name.split(" ")[0]}.`}
        sub="Here is what needs attention across your organisation."
      />

      <div className="grid grid-cols-2 gap-3 min-[840px]:grid-cols-4">
        <KpiCard label="Facilities you can see" value={facilityCount} />
        <KpiCard
          label="Open tasks"
          value={openTasks}
          action={<Link href="/app/tasks" className="text-sm font-semibold text-accent">See tasks →</Link>}
        />
        <KpiCard label="Overdue tasks" value={overdueTasks} delta={overdueTasks > 0 ? `${overdueTasks} need attention` : "None overdue"} />
        <KpiCard label="People in your organisation" value={userCount} />
      </div>

      {escalatedTasks.length > 0 && (
        <Card className="mt-4 border-bad bg-bad-bg p-4">
          <h2 className="text-h2 text-bad">{escalatedTasks.length} escalated {escalatedTasks.length === 1 ? "task" : "tasks"} — needs a manager</h2>
          <ul className="mt-2 space-y-2">
            {escalatedTasks.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  {t.title} {t.facility ? <span className="text-ink-2">· {t.facility.name}</span> : null}
                </span>
                <Link href={`/app/tasks/${t.id}`} className="font-semibold text-accent">
                  Open task →
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="mt-4 grid gap-4 min-[840px]:grid-cols-2">
        <Card className="p-4">
          <h2 className="text-h2">Latest tasks</h2>
          {recentTasks.length === 0 ? (
            <p className="mt-2 text-sm text-ink-2">No tasks yet. Create the first one from the Tasks page.</p>
          ) : (
            <table className="hos-responsive mt-2 w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-ink-3">
                  <th className="py-2 pr-2 font-semibold">Task</th>
                  <th className="py-2 pr-2 font-semibold">Where</th>
                  <th className="py-2 pr-2 font-semibold">Assigned to</th>
                  <th className="py-2 pr-2 font-semibold">Status</th>
                  <th className="py-2 font-semibold">Priority</th>
                </tr>
              </thead>
              <tbody>
                {recentTasks.map((t) => (
                  <tr key={t.id} className="border-b border-border last:border-0">
                    <td data-label="Task" className="py-2 pr-2">
                      <Link href={`/app/tasks/${t.id}`} className="font-semibold text-ink hover:text-accent">
                        {t.title}
                      </Link>
                    </td>
                    <td data-label="Where" className="py-2 pr-2 text-ink-2">{t.facility?.name ?? "Organisation"}</td>
                    <td data-label="Assigned to" className="py-2 pr-2">
                      {t.assignee ? <PersonCell name={t.assignee.name} /> : <span className="text-ink-2">Needs an owner</span>}
                    </td>
                    <td data-label="Status" className="py-2 pr-2">{taskPill(t.status)}</td>
                    <td data-label="Priority" className="py-2">{priorityPill(t.priority)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="mt-3 text-sm">
            <Link href="/app/tasks" className="font-semibold text-accent">See all tasks →</Link>
          </p>
        </Card>

        <Card className="p-4">
          <h2 className="text-h2">Your modules</h2>
          <ul className="mt-2 space-y-3 text-sm">
            <li className="flex items-start justify-between gap-2">
              <div>
                <p className="font-semibold">Clinic Operations</p>
                <p className="text-ink-2">Referrals, documents and clinic follow-up.</p>
              </div>
              <StatusPill variant="success">Live</StatusPill>
            </li>
            <li className="flex items-start justify-between gap-2">
              <div>
                <p className="font-semibold">LTC Operations</p>
                <p className="text-ink-2">Observations, handovers and care tasks.</p>
              </div>
              <StatusPill variant="success">Live</StatusPill>
            </li>
            <li className="flex items-start justify-between gap-2">
              <div>
                <p className="font-semibold">Integrations & Voice</p>
                <p className="text-ink-2">Simulated systems and simulated calls — demo data only.</p>
              </div>
              <StatusPill variant="success">Live</StatusPill>
            </li>
            <li className="flex items-start justify-between gap-2">
              <div>
                <p className="font-semibold">Shared foundation (this phase)</p>
                <p className="text-ink-2">Sign-in + MFA, roles, facilities, tasks, audit log.</p>
              </div>
              <StatusPill variant="success">Live</StatusPill>
            </li>
          </ul>
          {hasPermission(ctx.user.roles, "audit", "read") && (
            <p className="mt-3 text-sm">
              <Link href="/app/audit" className="font-semibold text-accent">Review the audit log →</Link>
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
