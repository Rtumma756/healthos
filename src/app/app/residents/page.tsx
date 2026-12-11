// Residents — the dedicated patient/resident screen (TEMPLATES.md
// W2 data table + P5 list: count + one toolbar row, decision column
// right after the name, labelled pills, fits 390px, row click opens
// the detail view). One unified list: clinic patients + LTC
// residents from the existing reference tables, filterable by
// facility and by type. Read-only.
//
// BOUNDARY (Phase 3 §9.7, Phase 4 §4): a reference is name + room +
// age only. No date of birth, no health-card number, no chart
// number, no clinical fields are stored or shown anywhere here.
// HealthOS is not the authoritative clinical record — the clinic or
// care home's own system holds the clinical record.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Callout, Card, EmptyState, PageHeader } from "@/components/ui";
import { ListToolbar } from "@/components/list-toolbar";
import { Avatar } from "@/components/avatar";
import { StatusPill } from "@/components/design-system";
import { listResidents, RESIDENTS_BOUNDARY_NOTE } from "@/lib/services/residents";

export const dynamic = "force-dynamic";

export default async function ResidentsPage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string; type?: string; facility?: string }>;
}) {
  const ctx = await requireSession();
  const db = getDb();
  const params = (await searchParams) ?? {};
  const q = (params.q ?? "").trim();
  const type = params.type === "clinic" || params.type === "ltc" ? params.type : "";
  const allowed = await facilityIdsFor(db, ctx);
  const facilityFilter = params.facility && allowed.includes(params.facility) ? params.facility : "";
  const facilities = await db.facility.findMany({
    where: { organizationId: ctx.user.organizationId, id: { in: allowed } },
    orderBy: { name: "asc" },
  });
  const canRead = hasPermission(ctx.user.roles, "residents", "read");
  const residents = canRead
    ? await listResidents(db, ctx, { q, type, facilityId: facilityFilter || undefined })
    : [];
  const filtered = q || type || facilityFilter;

  if (!canRead) {
    return (
      <EmptyState
        title="You cannot view residents"
        body="Your role does not allow reading residents. Ask your Organization Admin if you need access."
      />
    );
  }

  return (
    <div>
      <PageHeader
        title="Residents"
        sub="Clinic patients and long-term care residents — one list, name, room and age only."
      />
      <Callout tone="info">
        <span className="font-semibold">Not the clinical record. </span>
        {RESIDENTS_BOUNDARY_NOTE}
      </Callout>
      <div className="mt-4">
        <ListToolbar
          searchPlaceholder="Search by name, room or facility…"
          searchValue={q}
          filters={[
            {
              name: "type",
              label: "Type",
              value: type,
              options: [
                { value: "", label: "All people" },
                { value: "clinic", label: "Clinic patients" },
                { value: "ltc", label: "LTC residents" },
              ],
            },
            ...(facilities.length > 1
              ? [
                  {
                    name: "facility",
                    label: "Facility",
                    value: facilityFilter,
                    options: [
                      { value: "", label: "All facilities" },
                      ...facilities.map((f) => ({ value: f.id, label: f.name })),
                    ],
                  },
                ]
              : []),
          ]}
          count={`${residents.length} ${residents.length === 1 ? "person" : "people"}`}
          clearHref={filtered ? "/app/residents" : undefined}
        />
      </div>

      {residents.length === 0 ? (
        <EmptyState
          title="No residents yet"
          body={
            filtered
              ? "Nothing matches this search or filter. Clear it to see everyone."
              : "No patient or resident references yet — they appear here when a referral letter or care record names someone."
          }
        />
      ) : (
        <Card className="p-4">
          <table className="hos-responsive w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-ink-2">
                <th className="py-2 pr-2 font-semibold">Person</th>
                <th className="py-2 pr-2 font-semibold">Type</th>
                <th className="py-2 pr-2 font-semibold">Facility</th>
                <th className="py-2 pr-2 font-semibold">Age</th>
                <th className="py-2 font-semibold">Linked records</th>
              </tr>
            </thead>
            <tbody>
              {residents.map((r) => (
                <tr key={`${r.kind}-${r.id}`} className="border-b border-border last:border-0">
                  <td data-label="Person" className="py-2 pr-2">
                    <Link
                      href={`/app/residents/${r.id}`}
                      className="inline-flex items-center gap-2 font-semibold text-ink hover:text-accent"
                    >
                      <Avatar name={r.displayName} size={28} />
                      <span>
                        {r.displayName}
                        {r.roomLabel ? (
                          <span className="block text-xs font-normal text-ink-2">{r.roomLabel}</span>
                        ) : null}
                      </span>
                    </Link>
                  </td>
                  <td data-label="Type" className="py-2 pr-2">
                    {r.kind === "clinic" ? (
                      <StatusPill variant="info">Clinic patient</StatusPill>
                    ) : (
                      <StatusPill variant="success">LTC resident</StatusPill>
                    )}
                  </td>
                  <td data-label="Facility" className="py-2 pr-2">
                    {r.facilityName}
                  </td>
                  <td data-label="Age" className="py-2 pr-2">
                    {r.ageYears != null ? `${r.ageYears} years` : "—"}
                  </td>
                  <td data-label="Linked records" className="py-2">
                    {r.kind === "clinic" ? (
                      <span>
                        {r.referralsCount} {r.referralsCount === 1 ? "referral" : "referrals"}
                      </span>
                    ) : (
                      <span>
                        {r.observationsCount} {r.observationsCount === 1 ? "observation" : "observations"}
                        {" · "}
                        {r.handoversCount} {r.handoversCount === 1 ? "handover" : "handovers"}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-sm text-ink-2">
            Counts are live — referrals, observations and handovers linked to each person. Open a
            person to see those records.
          </p>
        </Card>
      )}
    </div>
  );
}
