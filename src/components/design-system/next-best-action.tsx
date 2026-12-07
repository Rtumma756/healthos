// NextBestAction — custom (proposal §3.5): the prioritised action
// list (OneDocket §5), one clear action per item, new items stagger
// in via AnimatedList (50ms/item, max 8, mount only).
"use client";

import type { ReactNode } from "react";
import { AnimatedList } from "./animated-list";

export interface NextAction {
  id: string;
  title: ReactNode;
  detail?: ReactNode;
  actionLabel?: string;
  onAction?: () => void;
  strong?: boolean;
}

export function NextBestAction({
  items,
  emptyText,
  className,
}: {
  items: NextAction[];
  emptyText?: string;
  className?: string;
}) {
  if (items.length === 0) {
    return <p className="small text-secondary mt-2 mb-0">{emptyText ?? "Nothing needs action right now."}</p>;
  }
  return (
    <AnimatedList className={className}>
      {items.map((a) => (
        <div key={a.id} className="d-flex justify-content-between align-items-start gap-2 py-1">
          <div className="small">
            <div className={a.strong ? "fw-semibold" : undefined}>{a.title}</div>
            {a.detail && <div className="text-secondary">{a.detail}</div>}
          </div>
          {a.actionLabel && a.onAction && (
            <button type="button" className="btn btn-sm btn-outline-primary flex-shrink-0" onClick={a.onAction}>
              {a.actionLabel}
            </button>
          )}
        </div>
      ))}
    </AnimatedList>
  );
}
