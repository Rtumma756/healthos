// Facility detail — one facility, its locations, departments and tasks.
// Facts live in a right-side details rail (ADO pattern): kind, address,
// phone, timezone, created and last modified — only facts already in
// the record. Read-only: create/delete stay on the list pages.
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor, requireFacilityAccess, requireOrgAccess } from "@/lib/access";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { PersonCell } from "@/components/avatar";
import { formatDate, formatDateTime } from "@/lib/dates";
import { priorityPill, taskPill } from "@/components/task-pill";

export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = {
  unit: "Unit",
  wing: "Wing",
  floor: "Floor",
  room: "Room",
  "clinic-room": "Clinic room",
};

export default async function FacilityDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireSession();
  const db = getDb();
  const { id } = await params;
  const facility = await db.facility.findUnique({
    where: { id },
    include: { _count: { select: { locations: true, departments: true, tasks: true } } },
  });
  if (!facility) notFound();
  try {
    requireOrgAccess(ctx, facility.organizationId);
    const allowed = await facilityIdsFor(db, ctx);
    requireFacilityAccess(ctx, allowed, facility.id);
  } catch {
    return <EmptyState title="You cannot view this facility" body="This facility belongs to another organisation or one you do not have access to." />;
  }
  const [locations, departments, tasks] = await Promise.all([
    db.location.findMany({ where: { facilityId: facility.id }, orderBy: { name: "asc" } }),
    db.department.findMany({ where: { facilityId: facility.id }, orderBy: { name: "asc" } }),
    db.task.findMany({
      where: { facilityId: facility.id },
      orderBy: { createdAt: "desc" },
      take: 10,
      include: { assignee: true },
    }),
  ]);

  return (
    <div>
      <PageHeader
        title={facility.name}
        sub={`${facility.kind === "ltc" ? "Long-term care home" : facility.kind === "clinic" ? "Clinic" : "Clinic + LTC"} · ${facility.address ?? "No address yet"}`}
        action={<Link href="/app/facilities" className="text-sm font-semibold text-accent">← All facilities</Link>}
      />

      <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card className="p-4">
            <h2 className="text-h2">Locations ({locations.length})</h2>
            {locations.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">
                No locations yet. <Link href="/app/locations" className="font-semibold text-accent">Add one →</Link>
              </p>
            ) : (
              <table className="hos-responsive mt-2 w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-ink-2">
                    <th className="py-2 pr-2 font-semibold">Location</th>
                    <th className="py-2 font-semibold">Type</th>
                  </tr>
                </thead>
                <tbody>
                  {locations.map((l) => (
                    <tr key={l.id} className="border-b border-border last:border-0">
                      <td data-label="Location" className="py-2 pr-2 font-semibold">{l.name}</td>
                      <td data-label="Type" className="py-2">{KIND_LABEL[l.kind] ?? l.kind}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Departments ({departments.length})</h2>
            {departments.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">
                No departments yet. <Link href="/app/departments" className="font-semibold text-accent">Add one →</Link>
              </p>
            ) : (
              <ul className="mt-2 space-y-1 text-sm">
                {departments.map((d) => (
                  <li key={d.id} className="border-b border-border py-2 last:border-0">
                    {d.name}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">Latest tasks ({tasks.length})</h2>
            {tasks.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">
                No tasks here yet. <Link href="/app/tasks" className="font-semibold text-accent">See all tasks →</Link>
              </p>
            ) : (
              <table className="hos-responsive mt-2 w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-ink-2">
                    <th className="py-2 pr-2 font-semibold">Task</th>
                    <th className="py-2 pr-2 font-semibold">Assigned to</th>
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
                      <td data-label="Assigned to" className="py-2 pr-2">
                        {t.assignee ? <PersonCell name={t.assignee.name} /> : <span className="text-ink-2">Needs an owner</span>}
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
            )}
            <p className="mt-3 text-sm">
              <Link href="/app/tasks" className="font-semibold text-accent">See all tasks →</Link>
            </p>
          </Card>
        </div>

        <aside className="min-w-0">
          <Card className="p-4">
            <h2 className="text-h2">Details</h2>
            <dl className="mt-3 space-y-3 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Type</dt>
                <dd>{facility.kind === "ltc" ? "Long-term care home" : facility.kind === "clinic" ? "Clinic" : "Clinic + LTC"}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Address</dt>
                <dd className="text-right">{facility.address ?? "—"}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Phone</dt>
                <dd>{facility.phone ?? "—"}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Timezone</dt>
                <dd>{facility.timezone}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Locations</dt>
                <dd className="font-semibold">{facility._count.locations}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Departments</dt>
                <dd className="font-semibold">{facility._count.departments}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Tasks</dt>
                <dd className="font-semibold">{facility._count.tasks}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Created</dt>
                <dd>{formatDate(facility.createdAt)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Last modified</dt>
                <dd>{formatDateTime(facility.updatedAt)}</dd>
              </div>
            </dl>
          </Card>
        </aside>
      </div>
    </div>
  );
}
