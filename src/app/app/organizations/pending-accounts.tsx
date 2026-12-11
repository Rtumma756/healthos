// Pending-accounts review — Organization Admin only. Each account
// that asked to join waits here until it is approved (with a role —
// Auditor, the lowest-privilege read-only role, unless the admin
// picks another — and at least one facility; an approved account
// with no facility sees nothing, D3) or rejected. The free-text
// facility request is matched to a facility and pre-selected when it
// matches exactly; the admin still chooses explicitly. Both actions
// write an audit event.
"use client";

import { ActionForm } from "@/components/action-form";
import { ROLES } from "@/lib/permissions";
import { approveRegistrationAction, rejectRegistrationAction } from "@/lib/actions";
import {
  DEFAULT_APPROVAL_ROLE,
  type FacilityOption,
  type PendingRegistration,
} from "@/lib/services/registration";
import { inputCls } from "@/app/auth/ui";
import { formatDateTime } from "@/lib/dates";

export function PendingAccounts({
  pending,
  facilities,
}: {
  pending: PendingRegistration[];
  facilities: FacilityOption[];
}) {
  if (pending.length === 0) {
    return <p className="mt-2 text-sm text-ink-2">No accounts are waiting for approval.</p>;
  }
  return (
    <ul className="mt-3 space-y-3">
      {pending.map((u) => (
        <li key={u.id} className="rounded-lg border border-border p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-sm font-semibold">{u.name}</p>
            <p className="text-sm text-ink-2">Asked {formatDateTime(u.createdAt)}</p>
          </div>
          <p className="mt-1 text-sm text-ink-2">{u.email}</p>
          <p className="mt-1 text-sm">
            Asked to join: <span className="font-semibold">{u.registrationRequest || "—"}</span>
          </p>
          <div className="mt-3 grid gap-3 min-[720px]:grid-cols-2">
            <ActionForm action={approveRegistrationAction} submitLabel="Approve" pendingLabel="Approving…">
              <input type="hidden" name="userId" value={u.id} />
              <label htmlFor={`role-${u.id}`} className="mb-1 block text-sm font-semibold text-ink">
                Role
              </label>
              <select id={`role-${u.id}`} name="role" defaultValue={DEFAULT_APPROVAL_ROLE} className={inputCls}>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                    {r === DEFAULT_APPROVAL_ROLE ? " (lowest access — read-only)" : ""}
                  </option>
                ))}
              </select>
              <p className="mb-3 mt-1 text-sm text-ink-2">
                After approval the account signs in and sets up two-factor sign-in first.
              </p>
              <fieldset className="mb-3">
                <legend className="mb-1 block text-sm font-semibold text-ink">Facilities this account can see</legend>
                {facilities.length === 0 ? (
                  <p className="text-sm text-ink-2">
                    No facilities exist yet — create one first, then approve this account.
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {facilities.map((f) => (
                      <li key={f.id}>
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            name="facilityIds"
                            value={f.id}
                            defaultChecked={u.matchedFacilityId === f.id}
                            className="h-4 w-4 shrink-0"
                          />
                          {f.name}
                          {u.matchedFacilityId === f.id ? (
                            <span className="text-ink-2">(matched from their request — check it is right)</span>
                          ) : null}
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-1 text-sm text-ink-2">
                  {u.matchedFacilityId
                    ? "At least one facility is required — without one the account sees nothing after approval."
                    : "Nothing matched what they asked for — pick at least one facility, or the account sees nothing after approval."}
                </p>
              </fieldset>
            </ActionForm>
            <ActionForm
              action={rejectRegistrationAction}
              submitLabel="Reject"
              pendingLabel="Rejecting…"
              tone="danger"
              confirm={{
                title: `Reject ${u.name}?`,
                body: (
                  <p>
                    This account will not be able to sign in. The person can ask again with a new request.
                  </p>
                ),
                confirmLabel: "Reject account",
              }}
            >
              <input type="hidden" name="userId" value={u.id} />
              <label htmlFor={`reason-${u.id}`} className="mb-1 block text-sm font-semibold text-ink">
                Reason (optional)
              </label>
              <input
                id={`reason-${u.id}`}
                name="reason"
                placeholder="Why this request was turned down"
                className={inputCls}
              />
              <p className="mb-3 mt-1 text-sm text-ink-2">The reason is kept in the audit log.</p>
            </ActionForm>
          </div>
        </li>
      ))}
    </ul>
  );
}
