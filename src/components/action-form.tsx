// Small client form wrapper: runs a server action, shows its message,
// and (because inputs are controlled) keeps what the user typed when
// the action fails (OneDocket 4b BUG 5/6 fixes).
// Stage C: 44px touch target on the submit button; `tone="danger"`
// for destructive actions (e.g. delete) so a destructive submit never
// looks like the primary action.
"use client";

import { useActionState, type ReactNode } from "react";
import { Callout } from "./ui";
import type { ActionState } from "@/lib/action-helpers";

export function ActionForm({
  action,
  children,
  submitLabel,
  pendingLabel = "Saving…",
  tone = "primary",
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  children: ReactNode;
  submitLabel: string;
  pendingLabel?: string;
  /** "danger" renders the submit as a red destructive button. */
  tone?: "primary" | "danger";
}) {
  const [state, formAction, pending] = useActionState(action, { ok: false } as ActionState);
  return (
    <form action={formAction} noValidate>
      {children}
      {state.message ? (
        <div className="mb-3">
          <Callout tone={state.ok ? "good" : "bad"}>{state.message}</Callout>
        </div>
      ) : null}
      <button
        type="submit"
        disabled={pending}
        className={
          tone === "danger"
            ? "inline-flex min-h-11 cursor-pointer items-center justify-center rounded-md bg-bad px-4 py-2 text-sm font-semibold text-white hover:bg-[#b91c1c] disabled:cursor-not-allowed disabled:opacity-50"
            : "inline-flex min-h-11 cursor-pointer items-center justify-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50"
        }
      >
        {pending ? pendingLabel : submitLabel}
      </button>
    </form>
  );
}
