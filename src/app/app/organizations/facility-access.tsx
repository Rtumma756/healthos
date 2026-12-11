// Facility assignment for existing users — Organization Admin only.
// Grants or revokes facility access for an already-approved account
// (the D3 repair path: accounts approved before the approval form
// granted facilities, and access changes afterwards). One small form
// per person: check the facilities they can see, save. Unchecking
// everything removes all access — explicit and audited, never
// silent. Pending accounts are not listed here; they get facilities
// at approval.
"use client";

import { ActionForm } from "@/components/action-form";
import { setUserFacilitiesAction } from "@/lib/actions";
import type { FacilityOption } from "@/lib/services/registration";

export interface FacilityAccessUser {
  id: string;
  name: string;
  email: string;
  status: string;
  facilityIds: string[];
}

export function FacilityAccess({
  users,
  facilities,
}: {
  users: FacilityAccessUser[];
  facilities: FacilityOption[];
}) {
  if (users.length === 0) {
    return <p className="mt-2 text-sm text-ink-2">No approved accounts yet.</p>;
  }
  if (facilities.length === 0) {
    return <p className="mt-2 text-sm text-ink-2">No facilities exist yet — create one first.</p>;
  }
  return (
    <ul className="mt-3 space-y-3">
      {users.map((u) => (
        <li key={u.id} className="rounded-lg border border-border p-3">
          <p className="text-sm font-semibold">{u.name}</p>
          <p className="mt-1 text-sm text-ink-2">
            {u.email} · {u.status}
          </p>
          <ActionForm action={setUserFacilitiesAction} submitLabel="Save facilities" pendingLabel="Saving…">
            <input type="hidden" name="userId" value={u.id} />
            <fieldset className="mb-3 mt-3">
              <legend className="mb-1 block text-sm font-semibold text-ink">Facilities this person can see</legend>
              <ul className="space-y-1">
                {facilities.map((f) => (
                  <li key={f.id}>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        name="facilityIds"
                        value={f.id}
                        defaultChecked={u.facilityIds.includes(f.id)}
                        className="h-4 w-4 shrink-0"
                      />
                      {f.name}
                    </label>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-sm text-ink-2">
                Uncheck everything to remove all facility access — the account then sees nothing until
                facilities are granted again.
              </p>
            </fieldset>
          </ActionForm>
        </li>
      ))}
    </ul>
  );
}
