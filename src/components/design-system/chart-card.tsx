// ChartCard — custom (proposal §3.5): a chart with its provenance
// visible — "Data as of …", axes with units, every bar/segment
// labelled, click a segment to drill down (action slot).
"use client";

import type { ReactNode } from "react";
import { cn } from "./cn";

export function ChartCard({
  title,
  asOf,
  action,
  children,
  className,
}: {
  title: string;
  asOf?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("ds-card p-3 h-100", className)}>
      <div className="ds-card-head">
        <h3 className="ds-card-title">{title}</h3>
        {action}
      </div>
      {asOf && <div className="ds-asof mt-1">{asOf}</div>}
      <div className="mt-2">{children}</div>
    </div>
  );
}
