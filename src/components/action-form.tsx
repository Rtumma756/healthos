// Small client form wrapper: runs a server action, shows its message,
// and (because inputs are controlled) keeps what the user typed when
// the action fails (OneDocket 4b BUG 5/6 fixes).
"use client";

import { useActionState, type ReactNode } from "react";
import { Callout } from "./ui";
import type { ActionState } from "@/lib/action-helpers";

export function ActionForm({
  action,
  children,
  submitLabel,
  pendingLabel = "Saving…",
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  children: ReactNode;
  submitLabel: string;
  pendingLabel?: string;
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
        className="inline-flex min-h-10 cursor-pointer items-center justify-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50"
      >
        {pending ? pendingLabel : submitLabel}
      </button>
    </form>
  );
}
