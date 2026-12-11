// Organisation page — read the organisation, its counts, and who is in it.
// Editing the organisation itself is an Organization Admin action; the
// edit surface is the facilities/locations/departments pages below it.
// Counts sit inline in the header (ADO pattern — no stats strip);
// organisation facts live in a right-side details rail.
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { listOrganizationFacilities, listPendingRegistrations } from "@/lib/services/registration";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill } from "@/components/design-system";
import { ListToolbar } from "@/components/list-toolbar";
import { PersonCell } from "@/components/avatar";
import { PendingAccounts } from "./pending-accounts";
import { FacilityAccess, type FacilityAccessUser } from "./facility-access";
import { formatDate, formatDateTime } from "@/lib/dates";

export const dynamic = "force-dynamic";

export default async function OrganizationPage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string }>;
}) {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "organizations", "read")) {
    return <EmptyState title="You cannot view this page" body="Your role does not allow reading organisation details. Ask your Organization Admin if you need access." />;
  }
  const db = getDb();
  const org = await db.organization.findUnique({ where: { id: ctx.user.organizationId } });
  if (!org) return <EmptyState title="Organisation not found" body="Your account is not attached to an organisation. Ask your Organization Admin for help." />;
  const params = (await searchParams) ?? {};
  const q = (params.q ?? "").trim();
  // Facility count is scoped to what the caller can see (facilityIdsFor:
  // Organization Admin sees all; everyone else only their access rows),
  // matching the Dashboard "Facilities you can see" KPI. People and
  // roles stay org-wide, matching the Dashboard "People in your
  // organisation" count.
  const allowed = await facilityIdsFor(db, ctx);
  const canReview = hasPermission(ctx.user.roles, "users", "update");
  const [facilities, users, roles, pending] = await Promise.all([
    db.facility.count({ where: { organizationId: org.id, id: { in: allowed } } }),
    db.user.count({ where: { organizationId: org.id } }),
    db.role.count({ where: { organizationId: org.id } }),
    canReview ? listPendingRegistrations(db, org.id) : Promise.resolve([]),
  ]);
  // Facility picker data for the admin controls (approval form +
  // facility assignment): the org's facilities, and each person's
  // current access. Admin-only — other roles never see the controls.
  const orgFacilities = canReview ? await listOrganizationFacilities(db, org.id) : [];
  const people = await db.user.findMany({
    where: {
      organizationId: org.id,
      ...(q
        ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] }
        : {}),
    },
    orderBy: { name: "asc" },
    include: { userRoles: { include: { role: true } } },
  });
  const facilityAccessByUser = new Map<string, { id: string; name: string }[]>();
  if (canReview) {
    const accessRows = await db.userFacilityAccess.findMany({
      where: { organizationId: org.id },
      include: { facility: { select: { id: true, name: true } } },
      orderBy: { facility: { name: "asc" } },
    });
    for (const row of accessRows) {
      const list = facilityAccessByUser.get(row.userId) ?? [];
      list.push({ id: row.facility.id, name: row.facility.name });
      facilityAccessByUser.set(row.userId, list);
    }
  }
  // Facility assignment covers accounts that are already in (active,
  // invited, suspended) — pending accounts get facilities at approval.
  const assignableUsers: FacilityAccessUser[] = canReview
    ? people
        .filter((u) => u.status !== "pending" && u.status !== "rejected")
        .map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          status: u.status,
          facilityIds: (facilityAccessByUser.get(u.id) ?? []).map((f) => f.id),
        }))
    : [];

  return (
    <div>
      <PageHeader
        title={org.name}
        sub={`${org.kind === "mixed" ? "Clinic + LTC" : org.kind} · ${org.province} · ${org.timezone} — ${facilities} ${facilities === 1 ? "facility you can see" : "facilities you can see"} · ${users} ${users === 1 ? "person" : "people"} · ${roles} roles`}
      />

      <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          {canReview ? (
            <Card className="mb-4 p-4">
              <h2 className="text-h2">Accounts waiting for approval</h2>
              <p className="mt-1 text-sm text-ink-2">
                {pending.length === 0
                  ? "People who ask for an account from the sign-in page wait here until you approve or reject them. Nothing here can see patient or resident details until it is approved."
                  : `${pending.length} ${pending.length === 1 ? "account is" : "accounts are"} waiting. Approving signs them in with the role you pick — Auditor (read-only) unless you choose another — and they set up two-factor sign-in first.`}
              </p>
              <PendingAccounts pending={pending} facilities={orgFacilities} />
            </Card>
          ) : null}
          {canReview ? (
            <Card className="mb-4 p-4">
              <h2 className="text-h2">Facility access</h2>
              <p className="mt-1 text-sm text-ink-2">
                Which facilities each approved account can see. An account with no facility sees
                nothing — no referrals, no diary bookings — until facilities are granted here.
                Changes are written to the audit log.
              </p>
              <FacilityAccess users={assignableUsers} facilities={orgFacilities} />
            </Card>
          ) : null}
          <ListToolbar
            searchPlaceholder="Search people by name or email…"
            searchValue={q}
            count={`${people.length} ${people.length === 1 ? "person" : "people"}`}
            clearHref={q ? "/app/organizations" : undefined}
          />
          <Card className="p-4">
            <h2 className="text-h2">People in this organisation</h2>
            {people.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">
                {q ? "No one matches this search. Clear it to see everyone." : "No people yet."}
              </p>
            ) : (
              <table className="hos-responsive mt-2 w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-ink-2">
                    <th className="py-2 pr-2 font-semibold">Name</th>
                    <th className="py-2 pr-2 font-semibold">Email</th>
                    <th className="py-2 pr-2 font-semibold">Role</th>
                    <th className="py-2 pr-2 font-semibold">Facilities</th>
                    <th className="py-2 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {people.map((u) => (
                    <tr key={u.id} className="border-b border-border last:border-0">
                      <td data-label="Name" className="py-2 pr-2 font-semibold">
                        <PersonCell name={u.name} />
                      </td>
                      <td data-label="Email" className="py-2 pr-2">{u.email}</td>
                      <td data-label="Role" className="py-2 pr-2">{u.userRoles.map((ur) => ur.role.name).join(", ") || "No role — sees nothing"}</td>
                      <td data-label="Facilities" className="py-2 pr-2">
                        {canReview
                          ? (facilityAccessByUser.get(u.id) ?? []).map((f) => f.name).join(", ") ||
                            "No facility access — sees nothing"
                          : "—"}
                      </td>
                      <td data-label="Status" className="py-2">
                        <span className="flex flex-wrap items-center gap-2">
                          {u.status === "active" ? (
                            <StatusPill variant="success">Active</StatusPill>
                          ) : u.status === "invited" ? (
                            <StatusPill variant="info">Invited</StatusPill>
                          ) : u.status === "pending" ? (
                            <StatusPill variant="info">Waiting for approval</StatusPill>
                          ) : u.status === "rejected" ? (
                            <StatusPill variant="danger">Rejected</StatusPill>
                          ) : (
                            <StatusPill variant="danger">Suspended</StatusPill>
                          )}
                          <span className="text-ink-2">{u.mfaEnabled ? "MFA on" : "MFA not set up"}</span>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="mt-3 text-sm text-ink-2">
              A person with no role sees nothing — least privilege by default. Anyone can ask for an account
              from the sign-in page; an Organization Admin approves each request before it can sign in.
            </p>
          </Card>
        </div>

        <aside className="min-w-0">
          <Card className="p-4">
            <h2 className="text-h2">Details</h2>
            <dl className="mt-3 space-y-3 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Type</dt>
                <dd>{org.kind === "mixed" ? "Clinic + LTC" : org.kind}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Province</dt>
                <dd>{org.province}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Timezone</dt>
                <dd>{org.timezone}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Facilities you can see</dt>
                <dd className="font-semibold">{facilities}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">People</dt>
                <dd className="font-semibold">{users}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Roles</dt>
                <dd className="font-semibold">{roles}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Data kept for</dt>
                <dd>{org.dataRetentionDays.toLocaleString("en-CA")} days</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Created</dt>
                <dd>{formatDate(org.createdAt)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Last modified</dt>
                <dd>{formatDateTime(org.updatedAt)}</dd>
              </div>
            </dl>
          </Card>
        </aside>
      </div>
    </div>
  );
}
