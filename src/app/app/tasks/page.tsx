// Tasks — one model, one list (P5). Filter by status; every row shows
// what is needed to compare without tapping in. Create via server action.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill } from "@/components/design-system";
import { createTaskAction } from "@/lib/actions";
import { TaskForm } from "./task-form";

export const dynamic = "force-dynamic";

export function taskPill(status: string, priority: string) {
  if (status === "done") return <StatusPill variant="success">Done</StatusPill>;
  if (priority === "urgent") return <StatusPill variant="danger">Urgent</StatusPill>;
  if (priority === "high") return <StatusPill variant="warning">High priority</StatusPill>;
  if (status === "in-progress") return <StatusPill variant="info">In progress</StatusPill>;
  return <StatusPill variant="neutral">Open</StatusPill>;
}

export default async function TasksPage({ searchParams }: { searchParams?: Promise<{ status?: string }> }) {
  const ctx = await requireSession();
  const db = getDb();
  const allowed = await facilityIdsFor(db, ctx);
  const params = (await searchParams) ?? {};
  const statusFilter = params.status && ["open", "in-progress", "done"].includes(params.status) ? params.status : undefined;
  const scope = { organizationId: ctx.user.organizationId, facilityId: { in: allowed } };
  const [tasks, facilities, people] = await Promise.all([
    db.task.findMany({
      where: { ...scope, ...(statusFilter ? { status: statusFilter } : {}) },
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      include: { facility: true, assignee: true },
    }),
    db.facility.findMany({ where: { organizationId: ctx.user.organizationId, id: { in: allowed } }, orderBy: { name: "asc" } }),
    db.user.findMany({ where: { organizationId: ctx.user.organizationId }, orderBy: { name: "asc" } }),
  ]);
  const canCreate = hasPermission(ctx.user.roles, "tasks", "create");
  const counts = {
    all: await db.task.count({ where: scope }),
    open: await db.task.count({ where: { ...scope, status: "open" } }),
    inProgress: await db.task.count({ where: { ...scope, status: "in-progress" } }),
    done: await db.task.count({ where: { ...scope, status: "done" } }),
  };

  return (
    <div>
      <PageHeader title="Tasks" sub="One task list for the clinic and the care home. Tasks carry across shifts and keep their full history." />
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Filter tasks">
        {([
          [undefined, `All (${counts.all})`],
          ["open", `Open (${counts.open})`],
          ["in-progress", `In progress (${counts.inProgress})`],
          ["done", `Done (${counts.done})`],
        ] as const).map(([s, label]) => (
          <Link
            key={label}
            href={s ? `/app/tasks?status=${s}` : "/app/tasks"}
            className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${statusFilter === s || (!statusFilter && !s) ? "border-accent bg-accent-tint text-accent" : "border-border bg-white text-ink"}`}
          >
            {label}
          </Link>
        ))}
      </div>

      {tasks.length === 0 ? (
        <EmptyState title="No tasks here" body={statusFilter ? "Nothing matches this filter. Try another one, or create a task." : "No tasks yet. Create the first one below — give it a title, a home, and someone to do it."} />
      ) : (
        <Card className="p-4">
          <table className="hos-responsive w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-ink-3">
                <th className="py-2 pr-2 font-semibold">Task</th>
                <th className="py-2 pr-2 font-semibold">Where</th>
                <th className="py-2 pr-2 font-semibold">Assigned to</th>
                <th className="py-2 pr-2 font-semibold">Due</th>
                <th className="py-2 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((t) => (
                <tr key={t.id} className="border-b border-border last:border-0">
                  <td data-label="Task" className="py-2 pr-2">
                    <Link href={`/app/tasks/${t.id}`} className="font-semibold text-ink hover:text-accent">{t.title}</Link>
                  </td>
                  <td data-label="Where" className="py-2 pr-2 text-ink-2">{t.facility?.name ?? "Organisation"}</td>
                  <td data-label="Assigned to" className="py-2 pr-2">{t.assignee?.name ?? "Needs an owner"}</td>
                  <td data-label="Due" className="py-2 pr-2">{t.dueAt ? new Date(t.dueAt).toLocaleDateString("en-CA") : "No due date"}</td>
                  <td data-label="Status" className="py-2">{taskPill(t.status, t.priority)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {canCreate && (
        <Card className="mt-4 p-4">
          <h2 className="text-h2">Add a task</h2>
          <div className="mt-3">
            <TaskForm
              action={createTaskAction}
              facilities={facilities.map((f) => ({ id: f.id, name: f.name }))}
              people={people.map((p) => ({ id: p.id, name: p.name }))}
            />
          </div>
        </Card>
      )}
    </div>
  );
}
