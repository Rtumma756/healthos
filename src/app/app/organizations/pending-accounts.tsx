// Pending-accounts review — Organization Admin only. Each account
// that asked to join waits here until it is approved (with a role —
// Auditor, the lowest-privilege read-only role, unless the admin
// picks another) or rejected. Both actions write an audit event.
"use client";

import { ActionForm } from "@/components/action-form";
import { ROLES } from "@/lib/permissions";
import { approveRegistrationAction, rejectRegistrationAction } from "@/lib/actions";
import { DEFAULT_APPROVAL_ROLE, type PendingRegistration } from "@/lib/services/registration";
import { inputCls } from "@/app/auth/ui";
import { formatDateTime } from "@/lib/dates";

export function PendingAccounts({ pending }: { pending: PendingRegistration[] }) {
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
