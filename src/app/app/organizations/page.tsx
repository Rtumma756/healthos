// Organisation page — read the organisation, its counts, and who is in it.
// Editing the organisation itself is an Organization Admin action; the
// edit surface is the facilities/locations/departments pages below it.
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function OrganizationPage() {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "organizations", "read")) {
    return <EmptyState title="You cannot view this page" body="Your role does not allow reading organisation details. Ask your Organization Admin if you need access." />;
  }
  const db = getDb();
  const org = await db.organization.findUnique({ where: { id: ctx.user.organizationId } });
  if (!org) return <EmptyState title="Organisation not found" body="Your account is not attached to an organisation. Ask your Organization Admin for help." />;
  const [facilities, users, roles] = await Promise.all([
    db.facility.count({ where: { organizationId: org.id } }),
    db.user.count({ where: { organizationId: org.id } }),
    db.role.count({ where: { organizationId: org.id } }),
  ]);
  const people = await db.user.findMany({
    where: { organizationId: org.id },
    orderBy: { name: "asc" },
    include: { userRoles: { include: { role: true } } },
  });

  return (
    <div>
      <PageHeader title={org.name} sub={`${org.kind === "mixed" ? "Clinic + LTC" : org.kind} · ${org.province} · ${org.timezone}`} />
      <div className="grid grid-cols-3 gap-3">
        <Card className="p-4">
          <p className="text-sm text-ink-2">Facilities</p>
          <p className="text-stat font-bold">{facilities}</p>
        </Card>
        <Card className="p-4">
          <p className="text-sm text-ink-2">People</p>
          <p className="text-stat font-bold">{users}</p>
        </Card>
        <Card className="p-4">
          <p className="text-sm text-ink-2">Roles</p>
          <p className="text-stat font-bold">{roles}</p>
        </Card>
      </div>

      <Card className="mt-4 p-4">
        <h2 className="text-h2">People in this organisation</h2>
        <table className="hos-responsive mt-2 w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-ink-3">
              <th className="py-2 pr-2 font-semibold">Name</th>
              <th className="py-2 pr-2 font-semibold">Email</th>
              <th className="py-2 pr-2 font-semibold">Role</th>
              <th className="py-2 font-semibold">Status</th>
            </tr>
          </thead>
          <tbody>
            {people.map((u) => (
              <tr key={u.id} className="border-b border-border last:border-0">
                <td data-label="Name" className="py-2 pr-2 font-semibold">{u.name}</td>
                <td data-label="Email" className="py-2 pr-2">{u.email}</td>
                <td data-label="Role" className="py-2 pr-2">{u.userRoles.map((ur) => ur.role.name).join(", ") || "No role — sees nothing"}</td>
                <td data-label="Status" className="py-2">{u.status}{u.mfaEnabled ? " · MFA on" : " · MFA not set up"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-sm text-ink-2">
          A person with no role sees nothing — least privilege by default. New users are added by your
          Organization Admin; there is no public sign-up.
        </p>
      </Card>
    </div>
  );
}
