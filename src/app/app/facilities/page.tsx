// Facilities — list + create + delete (P5 list pattern).
// Create/delete are server actions (src/lib/actions.ts) — permission +
// tenant checked on the server, audited in the same transaction.
// Single toolbar row (ADO pattern): search + count inline. Each card
// opens a detail view with a right-side details rail.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ListToolbar } from "@/components/list-toolbar";
import { ActionForm } from "@/components/action-form";
import { createFacilityAction, deleteFacilityAction } from "@/lib/actions";
import { FacilityForm } from "./facility-form";

export const dynamic = "force-dynamic";

export default async function FacilitiesPage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string }>;
}) {
  const ctx = await requireSession();
  const db = getDb();
  const allowed = await facilityIdsFor(db, ctx);
  const params = (await searchParams) ?? {};
  const q = (params.q ?? "").trim();
  const facilities = await db.facility.findMany({
    where: {
      organizationId: ctx.user.organizationId,
      id: { in: allowed },
      ...(q ? { name: { contains: q, mode: "insensitive" } } : {}),
    },
    orderBy: { name: "asc" },
    include: { _count: { select: { locations: true, departments: true, tasks: true } } },
  });
  const canCreate = hasPermission(ctx.user.roles, "facilities", "create");
  const canDelete = hasPermission(ctx.user.roles, "facilities", "delete");

  return (
    <div>
      <PageHeader title="Facilities" sub="Clinics and care homes in your organisation. Each one keeps its own tasks, locations and departments." />
      <ListToolbar
        searchPlaceholder="Search facilities by name…"
        searchValue={q}
        count={`${facilities.length} ${facilities.length === 1 ? "facility" : "facilities"}`}
        clearHref={q ? "/app/facilities" : undefined}
      />
      {facilities.length === 0 ? (
        <EmptyState
          title="No facilities yet"
          body={
            q
              ? "No facility matches this search. Clear it to see them all."
              : "Add your first facility — a clinic or a care home — to start organising work around it."
          }
        />
      ) : (
        <div className="grid gap-3 min-[840px]:grid-cols-2">
          {facilities.map((f) => (
            <Card key={f.id} className="p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-h2">
                    <Link href={`/app/facilities/${f.id}`} className="text-ink hover:text-accent">
                      {f.name}
                    </Link>
                  </h2>
                  <p className="text-sm text-ink-2">
                    {f.kind === "ltc" ? "Long-term care home" : f.kind === "clinic" ? "Clinic" : "Clinic + LTC"} · {f.address ?? "No address yet"}
                  </p>
                  <p className="mt-2 text-sm">
                    {f._count.locations} locations · {f._count.departments} departments · {f._count.tasks} tasks
                  </p>
                </div>
                {canDelete && (
                  <ActionForm
                    action={deleteFacilityAction}
                    submitLabel="Delete"
                    pendingLabel="Deleting…"
                    tone="danger"
                    confirm={{
                      title: `Delete ${f.name}?`,
                      confirmLabel: "Delete facility",
                      body: (
                        <p>
                          This permanently deletes the facility and its locations and departments. It is blocked
                          while the facility still has tasks — move or finish those first. The deletion is written
                          to the audit log.
                        </p>
                      ),
                    }}
                  >
                    <input type="hidden" name="id" value={f.id} />
                  </ActionForm>
                )}
              </div>
              <p className="mt-3 text-sm">
                <Link href={`/app/facilities/${f.id}`} className="font-semibold text-accent">View details →</Link>
                {" · "}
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
