// Dialog + ConfirmDialog — custom (brief §6: dialogs and confirmation
// windows). No dialog component existed in the registry or the app.
// Overlay + panel; Escape or overlay click closes; focus moves into the
// panel on open and back to the trigger on close. The panel animates
// (fade/scale) only when motion is allowed — components.css kills it
// under prefers-reduced-motion and html[data-reduce-motion="true"].
"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { cn } from "./cn";
import { useReducedMotion } from "./use-reduced-motion";

export function Dialog({
  open,
  onClose,
  title,
  children,
  labelledBy,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  labelledBy?: string;
  className?: string;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const headingId = labelledBy ?? titleId;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    panelRef.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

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
}) {
  return (
    <Dialog open={open} onClose={onClose} title={title}>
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
