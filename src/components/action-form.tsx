// Small client form wrapper: runs a server action, shows its message,
// and (because inputs are controlled) keeps what the user typed when
// the action fails (OneDocket 4b BUG 5/6 fixes).
// Stage C: 44px touch target on the submit button; `tone="danger"`
// for destructive actions (e.g. delete) so a destructive submit never
// looks like the primary action.
// Stage D: optional `confirm` — when set, the submit opens the registry
// ConfirmDialog first and the SAME server action runs only after the
// user confirms (requestSubmit on the same form, same FormData). UI-only:
// no action, permission, or redirect changed.
"use client";

import { useActionState, useRef, useState, type ReactNode } from "react";
import { Callout } from "./ui";
import { ConfirmDialog } from "./design-system/dialog";
import type { ActionState } from "@/lib/action-helpers";

export type ActionFormConfirm = {
  /** Dialog heading, e.g. "Delete Northview Clinic?" */
  title: string;
  /** Plain explanation of what will happen — what is lost, what survives. */
  body: ReactNode;
  /** Confirm-button label; defaults to the submit label. */
  confirmLabel?: string;
};

export function ActionForm({
  action,
  children,
  submitLabel,
  pendingLabel = "Saving…",
  tone = "primary",
  confirm,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  children: ReactNode;
  submitLabel: string;
  pendingLabel?: string;
  /** "danger" renders the submit as a red destructive button. */
  tone?: "primary" | "danger";
  /** When set, submit opens a ConfirmDialog first; the action runs only on confirm. */
  confirm?: ActionFormConfirm;
}) {
  const [state, formAction, pending] = useActionState(action, { ok: false } as ActionState);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  // The submit button opens the ConfirmDialog; pass it as the trigger so
  // focus returns to it on close (a click does not move focus in every
  // browser, so document.activeElement alone is not reliable — BUG-L2).
  const submitRef = useRef<HTMLButtonElement>(null);
  return (
    <form ref={formRef} action={formAction} noValidate>
      {children}
      {state.message ? (
        <div className="mb-3">
          <Callout tone={state.ok ? "good" : "bad"}>{state.message}</Callout>
        </div>
      ) : null}
      <button
        ref={submitRef}
        type={confirm ? "button" : "submit"}
        disabled={pending}
        aria-haspopup={confirm ? "dialog" : undefined}
        onClick={confirm ? () => setConfirmOpen(true) : undefined}
        className={
          tone === "danger"
            ? "inline-flex min-h-12 cursor-pointer items-center justify-center rounded-md bg-bad px-4 py-2 text-sm font-semibold text-white hover:bg-bad-dark disabled:cursor-not-allowed disabled:opacity-50"
            : "inline-flex min-h-12 cursor-pointer items-center justify-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50"
        }
      >
        {pending ? pendingLabel : submitLabel}
      </button>
      {confirm ? (
        <ConfirmDialog
          open={confirmOpen}
          onClose={() => setConfirmOpen(false)}
          onConfirm={() => {
            setConfirmOpen(false);
            formRef.current?.requestSubmit();
          }}
          title={confirm.title}
          confirmLabel={confirm.confirmLabel ?? submitLabel}
          destructive={tone === "danger"}
          triggerRef={submitRef}
        >
          {confirm.body}
        </ConfirmDialog>
      ) : null}
    </form>
  );
}
