// DataTable — custom (proposal §3.5): shadcn Table + W2/P5 rules.
// Count + as-of stamp above the table, decision column right after
// the name (caller's markup), status as labelled pill, 390px stacking
// (rows become labelled cards <= 575px) when the table carries
// className "ds-table-stack" and each td carries data-label.
"use client";

import type { ReactNode } from "react";
import { cn } from "./cn";

export function DataTable({
  title,
  count,
  asOf,
  action,
  children,
  className,
}: {
  title: string;
  count?: string;
  asOf?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("ds-card mb-3", className)}>
      <div className="p-3 pb-0">
        <div className="ds-table-head">
          <h2 className="ds-card-title">{title}</h2>
          {action}
        </div>
        {(count || asOf) && (
          <div className="ds-asof mt-1">
            {count}
            {count && asOf ? " · " : ""}
            {asOf}
          </div>
        )}
      </div>
      <div className="mt-2">{children}</div>
    </div>
  );
}
