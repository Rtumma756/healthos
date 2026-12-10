// Tasks — one model, one list (P5). Single toolbar row (ADO pattern):
// search + status + facility dropdowns, count inline. Server-side
// query-param filtering (status, facility, q) — unchanged semantics.
// Create via server action.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor, taskScope } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ListToolbar } from "@/components/list-toolbar";
import { PersonCell } from "@/components/avatar";
import { priorityPill, taskPill } from "@/components/task-pill";
import { formatCalendarDate } from "@/lib/dates";

export const dynamic = "force-dynamic";

export { priorityPill, taskPill } from "@/components/task-pill";

export default async function TasksPage({
  searchParams,
}: {
  searchParams?: Promise<{ status?: string; q?: string; facility?: string; module?: string; related?: string }>;
}) {
  const ctx = await requireSession();
  const db = getDb();
  const allowed = await facilityIdsFor(db, ctx);
  const params = (await searchParams) ?? {};
  const statusFilter =
    params.status && ["open", "in-progress", "done", "notdone"].includes(params.status) ? params.status : "";
  const moduleFilter = ["clinic", "ltc", "shared"].includes(params.module ?? "") ? params.module! : "";
  const relatedFilter = ["document", "task", "workflow", "communication", "referral", "observation", "handover"].includes(params.related ?? "")
    ? params.related!
    : "";
  const q = (params.q ?? "").trim();
  const facilityFilter =
    params.facility && allowed.includes(params.facility) ? params.facility : "";
  // Org-wide tasks (facilityId NULL) are in scope too — see taskScope.
  const scope = taskScope(ctx, allowed);
  const [tasks, facilities] = await Promise.all([
    db.task.findMany({
      where: {
        ...scope,
        ...(statusFilter === "notdone" ? { status: { not: "done" } } : statusFilter ? { status: statusFilter } : {}),
        ...(moduleFilter ? { module: moduleFilter } : {}),
        ...(relatedFilter ? { relatedEntityType: relatedFilter } : {}),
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
  ]);
  const canCreate = hasPermission(ctx.user.roles, "tasks", "create");
  const filtered = statusFilter || q || facilityFilter || moduleFilter || relatedFilter;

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
              { value: "notdone", label: "Not done" },
            ],
          },
          {
            name: "module",
            label: "Module",
            value: moduleFilter,
            options: [
              { value: "", label: "All modules" },
              { value: "clinic", label: "Clinic" },
              { value: "ltc", label: "LTC" },
              { value: "shared", label: "Shared" },
            ],
          },
          {
            name: "related",
            label: "Linked to",
            value: relatedFilter,
            options: [
              { value: "", label: "Anything" },
              { value: "referral", label: "A referral" },
              { value: "observation", label: "An observation" },
              { value: "handover", label: "A handover" },
              { value: "document", label: "A document" },
              { value: "workflow", label: "A workflow" },
              { value: "task", label: "A task" },
              { value: "communication", label: "A message" },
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
            <Link
              href="/app/tasks/new"
              className="inline-flex min-h-11 items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark"
            >
              + New task
            </Link>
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
              : "No tasks yet. Use the + New task button above — give it a title, a home, and someone to do it."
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
                <th className="py-2 pr-2 font-semibold">Status</th>
                <th className="py-2 font-semibold">Priority</th>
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
                    {t.dueAt ? formatCalendarDate(t.dueAt) : "No due date"}
                  </td>
                  <td data-label="Status" className="py-2 pr-2">
                    {taskPill(t.status)}
                  </td>
                  <td data-label="Priority" className="py-2">
                    {priorityPill(t.priority)}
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
