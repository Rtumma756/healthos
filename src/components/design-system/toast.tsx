// Toast + ToastStack — custom (brief §6: notifications and alerts).
// Distinct from the app-level Callout (inline, persistent alert):
// a Toast is transient, dismissible, and lives in a fixed stack.
// Tone is always named in text ("Warning: …"), never colour alone.
// Auto-dismiss is opt-in and pauses nothing; the dismiss button is
// always present. Slide-in animates only when motion is allowed —
// components.css kills it under prefers-reduced-motion and
// html[data-reduce-motion="true"].
"use client";

import { useEffect } from "react";
import { cn } from "./cn";

export type ToastTone = "info" | "success" | "warning" | "danger";

const TONE_LABEL: Record<ToastTone, string> = {
  info: "Note",
  success: "Done",
  warning: "Warning",
  danger: "Error",
};

export interface ToastItem {
  id: string;
  tone: ToastTone;
  title: string;
  body?: string;
}

export function Toast({
  tone,
  title,
  body,
  onDismiss,
  autoDismissMs,
}: {
  tone: ToastTone;
  title: string;
  body?: string;
  onDismiss?: () => void;
  /** Opt-in auto-dismiss. The dismiss button is always rendered. */
  autoDismissMs?: number;
}) {
  useEffect(() => {
    if (!autoDismissMs || !onDismiss) return;
    const t = window.setTimeout(onDismiss, autoDismissMs);
    return () => window.clearTimeout(t);
  }, [autoDismissMs, onDismiss]);

  return (
    <div className={cn("ds-toast", `ds-toast-${tone}`)} role={tone === "warning" || tone === "danger" ? "alert" : "status"}>
      <div className="ds-toast-text">
        <strong>
          {TONE_LABEL[tone]}: {title}
        </strong>
        {body ? <span className="ds-toast-body">{body}</span> : null}
      </div>
      {onDismiss ? (
        <button type="button" className="ds-toast-dismiss" onClick={onDismiss} aria-label="Dismiss notification">
          ×
        </button>
      ) : null}
    </div>
  );
}

export function ToastStack({ toasts, onDismiss }: { toasts: ToastItem[]; onDismiss?: (id: string) => void }) {
  if (toasts.length === 0) return null;
  return (
    <div className="ds-toast-stack" aria-live="polite">
      {toasts.map((t) => (
        <Toast key={t.id} tone={t.tone} title={t.title} body={t.body} onDismiss={onDismiss ? () => onDismiss(t.id) : undefined} />
      ))}
    </div>
  );
}
