// Facilities — list + create + delete (P5 list pattern).
// Create/delete are server actions (src/lib/actions.ts) — permission +
// tenant checked on the server, audited in the same transaction.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ActionForm } from "@/components/action-form";
import { createFacilityAction, deleteFacilityAction } from "@/lib/actions";
import { FacilityForm } from "./facility-form";

export const dynamic = "force-dynamic";

export default async function FacilitiesPage() {
  const ctx = await requireSession();
  const db = getDb();
  const allowed = await facilityIdsFor(db, ctx);
  const facilities = await db.facility.findMany({
    where: { organizationId: ctx.user.organizationId, id: { in: allowed } },
    orderBy: { name: "asc" },
    include: { _count: { select: { locations: true, departments: true, tasks: true } } },
  });
  const canCreate = hasPermission(ctx.user.roles, "facilities", "create");
  const canDelete = hasPermission(ctx.user.roles, "facilities", "delete");

  return (
    <div>
      <PageHeader title="Facilities" sub="Clinics and care homes in your organisation. Each one keeps its own tasks, locations and departments." />
      {facilities.length === 0 ? (
        <EmptyState
          title="No facilities yet"
          body="Add your first facility — a clinic or a care home — to start organising work around it."
        />
      ) : (
        <div className="grid gap-3 min-[840px]:grid-cols-2">
          {facilities.map((f) => (
            <Card key={f.id} className="p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-h2">{f.name}</h2>
                  <p className="text-sm text-ink-2">
                    {f.kind === "ltc" ? "Long-term care home" : f.kind === "clinic" ? "Clinic" : "Clinic + LTC"} · {f.address ?? "No address yet"}
                  </p>
                  <p className="mt-2 text-sm">
                    {f._count.locations} locations · {f._count.departments} departments · {f._count.tasks} tasks
                  </p>
                </div>
                {canDelete && (
                  <ActionForm action={deleteFacilityAction} submitLabel="Delete" pendingLabel="Deleting…">
                    <input type="hidden" name="id" value={f.id} />
                  </ActionForm>
                )}
              </div>
              <p className="mt-3 text-sm">
                <Link href="/app/locations" className="font-semibold text-accent">Locations →</Link>
                {" · "}
                <Link href="/app/departments" className="font-semibold text-accent">Departments →</Link>
              </p>
            </Card>
          ))}
        </div>
      )}

      {canCreate && (
        <Card className="mt-4 p-4">
          <h2 className="text-h2">Add a facility</h2>
          <div className="mt-3">
            <FacilityForm action={createFacilityAction} submitLabel="Add facility" />
          </div>
        </Card>
      )}
    </div>
  );
}
