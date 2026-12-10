// Dialog + ConfirmDialog — custom (brief §6: dialogs and confirmation
// windows). No dialog component existed in the registry or the app.
// Overlay + panel; Escape or overlay click closes; focus moves into the
// panel on open, Tab is trapped inside the panel while open, and focus
// returns to the trigger on close. The panel animates (fade/scale) only
// when motion is allowed — components.css kills it under
// prefers-reduced-motion and html[data-reduce-motion="true"].
// Focus return: the element that opened the dialog is saved on open
// (document.activeElement), or taken from the optional triggerRef when
// the caller knows the trigger — a click does not move focus in every
// browser (Safari leaves focus on <body>), so callers that open the
// dialog from a button should pass that button's ref.
"use client";

import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { cn } from "./cn";
import { useReducedMotion } from "./use-reduced-motion";

export function Dialog({
  open,
  onClose,
  title,
  children,
  labelledBy,
  className,
  triggerRef,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  labelledBy?: string;
  className?: string;
  /** Element to return focus to on close. Defaults to the element that
      had focus when the dialog opened. */
  triggerRef?: RefObject<HTMLElement | null>;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const savedTriggerRef = useRef<HTMLElement | null>(null);
  // onClose is usually an inline arrow (new identity every render);
  // keep it in a ref so the effect below runs only on open/close.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const reduced = useReducedMotion();
  const headingId = labelledBy ?? titleId;

  useEffect(() => {
    if (!open) return;
    // Save the trigger before moving focus into the panel.
    savedTriggerRef.current =
      triggerRef?.current ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const panel = panelRef.current;
    panel?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !panel) return;
      // Focus trap: keep Tab cycling inside the panel.
      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.getClientRects().length > 0);
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!panel.contains(active)) {
        // Focus is on the panel itself (or escaped it): pull it back in.
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      // Return focus to the trigger when the dialog closes.
      const trigger = savedTriggerRef.current;
      savedTriggerRef.current = null;
      if (trigger && document.contains(trigger)) trigger.focus();
    };
  }, [open, triggerRef]);

  if (!open) return null;
  return (
    <div
      className="ds-dialog-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        data-motion={reduced ? "reduced" : "full"}
        className={cn("ds-dialog-panel", className)}
      >
        <h2 id={headingId} className="ds-dialog-title">
          {title}
        </h2>
        <div className="ds-dialog-body">{children}</div>
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  children,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = false,
  busy = false,
  triggerRef,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: ReactNode;
  children: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  /** Element to return focus to on close (see Dialog). */
  triggerRef?: RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog open={open} onClose={onClose} title={title} triggerRef={triggerRef}>
      {children}
      <div className="ds-dialog-actions">
        <button type="button" className="ds-btn ds-btn-secondary" onClick={onClose} disabled={busy}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className={cn("ds-btn", destructive ? "ds-btn-danger" : "ds-btn-primary")}
          onClick={onConfirm}
          disabled={busy}
        >
          {busy ? "Working…" : confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
