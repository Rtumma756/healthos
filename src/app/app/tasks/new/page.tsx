// New task — the create form lives on its own page (ADO pattern:
// the Tasks list has no always-visible form; "+ New task" links here).
// Create itself is unchanged: createTaskAction revalidates /app/tasks
// and redirects there after a successful create.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { createTaskAction } from "@/lib/actions";
import { TaskForm } from "../task-form";
import { listAssigneesForFacility } from "@/lib/services/assignees";

export const dynamic = "force-dynamic";

export default async function NewTaskPage() {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "tasks", "create")) {
    return (
      <EmptyState
        title="You cannot create tasks"
        body="Your role does not allow creating tasks. Ask your Organization Admin if you need access."
      />
    );
  }
  const db = getDb();
  const allowed = await facilityIdsFor(db, ctx);
  const [facilities, people] = await Promise.all([
    db.facility.findMany({
      where: { organizationId: ctx.user.organizationId, id: { in: allowed } },
      orderBy: { name: "asc" },
    }),
    // Phase 2 (D8 fix): assignees carry their facility access so the
    // form only offers people who can work at the chosen facility.
    listAssigneesForFacility(db, ctx.user.organizationId, null),
  ]);

  return (
    <div>
      <PageHeader
        title="New task"
        sub="Give it a title, a home, and someone to do it."
        action={<Link href="/app/tasks" className="text-sm font-semibold text-accent">← All tasks</Link>}
      />
      <Card className="max-w-2xl p-4">
        <TaskForm
          action={createTaskAction}
          facilities={facilities.map((f) => ({ id: f.id, name: f.name }))}
          people={people}
        />
      </Card>
    </div>
  );
}
