// Settings — roles & permissions (read-only view of the capability
// matrix), your session, and the PHIPA gates. Changing roles is a
// Phase 2 administration surface; the matrix itself is seeded from
// src/lib/permissions.ts and enforced on the server today.
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { ROLE_PERMISSION_MATRIX, ROLES, RESOURCES } from "@/lib/permissions";
import { Card, PageHeader } from "@/components/ui";
import { PersonCell } from "@/components/avatar";
import { PHIPA_GATES, phipaGateState, realPhiAllowed } from "@/lib/phipa-gates";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const ctx = await requireSession();
  const db = getDb();
  const org = await db.organization.findUnique({ where: { id: ctx.user.organizationId } });
  const gates = phipaGateState();

  return (
    <div>
      <PageHeader title="Settings" sub="Roles, your session, and the PHIPA gates that still need a human process." />
      <div className="grid gap-4 min-[840px]:grid-cols-2">
        <Card className="p-4">
          <h2 className="text-h2">Your session</h2>
          <dl className="mt-2 space-y-1 text-sm">
            <div className="flex justify-between gap-4"><dt className="text-ink-2">Signed in as</dt><dd className="font-semibold"><PersonCell name={ctx.user.name} size={28} /> <span className="text-ink-2">({ctx.user.email})</span></dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-2">Organisation</dt><dd>{org?.name ?? "—"}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-2">Roles</dt><dd>{ctx.user.roles.join(", ") || "No role — sees nothing"}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-2">MFA</dt><dd>{ctx.user.mfaEnabled ? "On — two-factor sign-in" : "Not set up"}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-2">Session length</dt><dd>12 hours, then sign in again</dd></div>
          </dl>
          <p className="mt-3 text-sm text-ink-2">
            Sessions end after 12 hours. MFA is required for every organisation user — there is no way to turn it off for yourself.
          </p>
        </Card>

        <Card className="p-4">
          <h2 className="text-h2">PHIPA gates — process, not code</h2>
          <p className="mt-2 text-sm text-ink-2">
            Phase 1 builds the technical controls (Canadian encrypted storage, role-based access, audit logs,
            session timeouts). Four gates still need a human process before any real patient or resident data
            enters HealthOS — they are documented in the repo’s PHIPA-GATES.md and are NOT claimed done:
          </p>
          <ul className="mt-2 space-y-1 text-sm">
            {PHIPA_GATES.map((gate) => (
              <li key={gate.id} className="flex justify-between gap-4">
                <span>{gate.label}</span>
                <span className="font-semibold">{gates[gate.id] ? "Marked done" : "Not done"}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-ink-2">
            Real patient or resident data: {realPhiAllowed() ? "all gates marked done — still needs the signed documents behind them" : "not allowed — synthetic demo data only"}.
          </p>
        </Card>
      </div>

      <Card className="mt-4 p-4">
        <h2 className="text-h2">Roles &amp; what each one may do</h2>
        <p className="mt-1 text-sm text-ink-2">
          The capability matrix — the human-readable source of the server-enforced permissions. A role not listed
          for something has NO access to it. Your roles: <strong>{ctx.user.roles.join(", ") || "none"}</strong>.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <caption className="sr-only">Capability matrix — which actions each role may perform on each resource. A blank cell means no access.</caption>
            <thead>
              <tr className="border-b border-border text-left text-ink-2">
                <th scope="col" className="py-2 pr-2 font-semibold">Role</th>
                {RESOURCES.map((r) => (
                  <th key={r} scope="col" className="py-2 pr-2 font-semibold">{r}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROLES.map((role) => {
                const perms = ROLE_PERMISSION_MATRIX[role];
                return (
                  <tr key={role} className="border-b border-border last:border-0">
                    <th scope="row" className="py-2 pr-2 text-left font-semibold">{role}</th>
                    {RESOURCES.map((r) => {
                      const actions = perms.filter((p) => p.resource === r).map((p) => p.action);
                      return (
                        <td key={r} className="py-2 pr-2 text-ink-2">
                          {actions.length > 0 ? actions.join(", ") : "—"}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
