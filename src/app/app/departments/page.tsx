// Departments — list + create. A department belongs to one facility
// (Nursing, Front Desk, Physiotherapy…).
// Single toolbar row (ADO pattern): search + facility dropdown, count inline.
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ListToolbar } from "@/components/list-toolbar";
import { createDepartmentAction } from "@/lib/actions";
import { DepartmentForm } from "./department-form";

export const dynamic = "force-dynamic";

export default async function DepartmentsPage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string; facility?: string }>;
}) {
  const ctx = await requireSession();
  const db = getDb();
  const allowed = await facilityIdsFor(db, ctx);
  const params = (await searchParams) ?? {};
  const q = (params.q ?? "").trim();
  const facilityFilter = params.facility && allowed.includes(params.facility) ? params.facility : "";
  const [facilities, departments] = await Promise.all([
    db.facility.findMany({ where: { organizationId: ctx.user.organizationId, id: { in: allowed } }, orderBy: { name: "asc" } }),
    db.department.findMany({
      where: {
        organizationId: ctx.user.organizationId,
        facilityId: { in: allowed },
        ...(facilityFilter ? { facilityId: facilityFilter } : {}),
        ...(q ? { name: { contains: q, mode: "insensitive" } } : {}),
      },
      orderBy: [{ facilityId: "asc" }, { name: "asc" }],
      include: { facility: true },
    }),
  ]);
  const canCreate = hasPermission(ctx.user.roles, "departments", "create");
  const filtered = q || facilityFilter;

  return (
    <div>
      <PageHeader title="Departments" sub="Teams inside each facility — Nursing, Front Desk, Personal Support, and the rest." />
      <ListToolbar
        searchPlaceholder="Search departments by name…"
        searchValue={q}
        filters={[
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
        count={`${departments.length} ${departments.length === 1 ? "department" : "departments"}`}
        clearHref={filtered ? "/app/departments" : undefined}
      />
      {departments.length === 0 ? (
        <EmptyState
          title="No departments yet"
          body={
            filtered
              ? "Nothing matches this search or filter. Clear it to see them all."
              : "Add a department to a facility so work can be grouped by team."
          }
        />
      ) : (
        <Card className="p-4">
          <table className="hos-responsive w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-ink-2">
                <th className="py-2 pr-2 font-semibold">Department</th>
                <th className="py-2 font-semibold">Facility</th>
              </tr>
            </thead>
            <tbody>
              {departments.map((d) => (
                <tr key={d.id} className="border-b border-border last:border-0">
                  <td data-label="Department" className="py-2 pr-2 font-semibold">{d.name}</td>
                  <td data-label="Facility" className="py-2">{d.facility.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {canCreate && facilities.length > 0 && (
        <Card className="mt-4 p-4">
          <h2 className="text-h2">Add a department</h2>
          <div className="mt-3">
            <DepartmentForm action={createDepartmentAction} facilities={facilities.map((f) => ({ id: f.id, name: f.name }))} />
          </div>
        </Card>
      )}
    </div>
  );
}
