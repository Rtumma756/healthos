// Tasks — one model, one list (P5). Single toolbar row (ADO pattern):
// search + status + facility dropdowns, count inline. Server-side
// query-param filtering (status, facility, q) — unchanged semantics.
// Create via server action.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ListToolbar } from "@/components/list-toolbar";
import { PersonCell } from "@/components/avatar";
import { taskPill } from "@/components/task-pill";
import { createTaskAction } from "@/lib/actions";
import { TaskForm } from "./task-form";

export const dynamic = "force-dynamic";

export { taskPill } from "@/components/task-pill";

export default async function TasksPage({
  searchParams,
}: {
  searchParams?: Promise<{ status?: string; q?: string; facility?: string }>;
}) {
  const ctx = await requireSession();
  const db = getDb();
  const allowed = await facilityIdsFor(db, ctx);
  const params = (await searchParams) ?? {};
  const statusFilter =
    params.status && ["open", "in-progress", "done"].includes(params.status) ? params.status : "";
  const q = (params.q ?? "").trim();
  const facilityFilter =
    params.facility && allowed.includes(params.facility) ? params.facility : "";
  const scope = { organizationId: ctx.user.organizationId, facilityId: { in: allowed } };
  const [tasks, facilities, people] = await Promise.all([
    db.task.findMany({
      where: {
        ...scope,
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(facilityFilter ? { facilityId: facilityFilter } : {}),
        ...(q ? { title: { contains: q, mode: "insensitive" } } : {}),
      },
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      include: { facility: true, assignee: true },
    }),
    db.facility.findMany({
      where: { organizationId: ctx.user.organizationId, id: { in: allowed } },
      orderBy: { name: "asc" },
    }),
    db.user.findMany({ where: { organizationId: ctx.user.organizationId }, orderBy: { name: "asc" } }),
  ]);
  const canCreate = hasPermission(ctx.user.roles, "tasks", "create");
  const filtered = statusFilter || q || facilityFilter;

  return (
    <div>
      <PageHeader
        title="Tasks"
        sub="One task list for the clinic and the care home. Tasks carry across shifts and keep their full history."
      />
      <ListToolbar
        searchPlaceholder="Search tasks by title…"
        searchValue={q}
        filters={[
          {
            name: "status",
            label: "Status",
            value: statusFilter,
            options: [
              { value: "", label: "All statuses" },
              { value: "open", label: "Open" },
              { value: "in-progress", label: "In progress" },
              { value: "done", label: "Done" },
            ],
          },
          {
            name: "facility",
            label: "Facility",
            value: facilityFilter,
            options: [
              { value: "", label: "All facilities" },
              ...facilities.map((f) => ({ value: f.id, label: f.name })),
            ],
          },
        ]}
        count={`${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}`}
        action={
          canCreate ? (
            <a
              href="#add-task"
              className="inline-flex min-h-10 items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark"
            >
              + New task
            </a>
          ) : undefined
        }
        clearHref={filtered ? "/app/tasks" : undefined}
      />

      {tasks.length === 0 ? (
        <EmptyState
          title="No tasks here"
          body={
            filtered
              ? "Nothing matches this search or filter. Clear it, or try different words."
              : "No tasks yet. Create the first one below — give it a title, a home, and someone to do it."
          }
        />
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
                    <Link href={`/app/tasks/${t.id}`} className="font-semibold text-ink hover:text-accent">
                      {t.title}
                    </Link>
                  </td>
                  <td data-label="Where" className="py-2 pr-2 text-ink-2">
                    {t.facility?.name ?? "Organisation"}
                  </td>
                  <td data-label="Assigned to" className="py-2 pr-2">
                    {t.assignee ? (
                      <PersonCell name={t.assignee.name} />
                    ) : (
                      <span className="text-ink-2">Needs an owner</span>
                    )}
                  </td>
                  <td data-label="Due" className="py-2 pr-2">
                    {t.dueAt ? new Date(t.dueAt).toLocaleDateString("en-CA") : "No due date"}
                  </td>
                  <td data-label="Status" className="py-2">
                    {taskPill(t.status, t.priority)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {canCreate && (
        <Card id="add-task" className="mt-4 scroll-mt-4 p-4">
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
