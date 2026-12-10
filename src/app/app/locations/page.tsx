// Locations — list + create. A location belongs to one facility
// (unit, wing, floor, room). Scoped to facilities the user can see.
// Single toolbar row (ADO pattern): search + facility dropdown, count inline.
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ListToolbar } from "@/components/list-toolbar";
import { createLocationAction } from "@/lib/actions";
import { LocationForm } from "./location-form";

export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = {
  unit: "Unit",
  wing: "Wing",
  floor: "Floor",
  room: "Room",
  "clinic-room": "Clinic room",
};

export default async function LocationsPage({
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
  const [facilities, locations] = await Promise.all([
    db.facility.findMany({ where: { organizationId: ctx.user.organizationId, id: { in: allowed } }, orderBy: { name: "asc" } }),
    db.location.findMany({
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
  const canCreate = hasPermission(ctx.user.roles, "locations", "create");
  const filtered = q || facilityFilter;

  return (
    <div>
      <PageHeader title="Locations" sub="Units, wings, floors and rooms inside each facility — so work can be found where it happens." />
      <ListToolbar
        searchPlaceholder="Search locations by name…"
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
        count={`${locations.length} ${locations.length === 1 ? "location" : "locations"}`}
        clearHref={filtered ? "/app/locations" : undefined}
      />
      {locations.length === 0 ? (
        <EmptyState
          title="No locations yet"
          body={
            filtered
              ? "Nothing matches this search or filter. Clear it to see them all."
              : "Add a location to a facility — for example “Unit 2B” or “Exam Room 3” — so tasks can point at the right place."
          }
        />
      ) : (
        <Card className="p-4">
          <table className="hos-responsive w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-ink-2">
                <th className="py-2 pr-2 font-semibold">Location</th>
                <th className="py-2 pr-2 font-semibold">Type</th>
                <th className="py-2 font-semibold">Facility</th>
              </tr>
            </thead>
            <tbody>
              {locations.map((l) => (
                <tr key={l.id} className="border-b border-border last:border-0">
                  <td data-label="Location" className="py-2 pr-2 font-semibold">{l.name}</td>
                  <td data-label="Type" className="py-2 pr-2">{KIND_LABEL[l.kind] ?? l.kind}</td>
                  <td data-label="Facility" className="py-2">{l.facility.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {canCreate && facilities.length > 0 && (
        <Card className="mt-4 p-4">
          <h2 className="text-h2">Add a location</h2>
          <div className="mt-3">
            <LocationForm action={createLocationAction} facilities={facilities.map((f) => ({ id: f.id, name: f.name }))} />
          </div>
        </Card>
      )}
    </div>
  );
}
