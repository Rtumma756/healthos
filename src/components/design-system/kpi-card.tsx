// KpiCard — custom (proposal §3.5): Tremor Metric + Magic UI
// NumberTicker + a labelled delta + the action the figure implies
// (P3 rule: every metric that implies work carries its button).
// One figure + labelled caption + delta + action slot. While loading
// it renders a Skeleton that preserves the card's layout.
"use client";

import type { ReactNode } from "react";
import { NumberTicker } from "./number-ticker";
import { cn } from "./cn";

export function KpiCard({
  label,
  value,
  format,
  delta,
  deltaLabel,
  action,
  asOf,
  loading,
  className,
}: {
  label: string;
  value: number;
  format?: (n: number) => string;
  /** e.g. "+2.4%" — always text, with an arrow char, never colour alone. */
  delta?: string;
  deltaLabel?: string;
  action?: ReactNode;
  asOf?: string;
  loading?: boolean;
  className?: string;
}) {
  const deltaKind = delta == null ? "flat" : delta.trim().startsWith("+") ? "up" : delta.trim().startsWith("-") ? "down" : "flat";
  return (
    <div className={cn("ds-card p-3 h-100", className)}>
      <div className="ds-kpi-label">{label}</div>
      {loading ? (
        <span className="ds-skeleton mt-2" style={{ width: "60%", height: 28 }} aria-hidden="true" />
      ) : (
        <div className="ds-kpi-figure mt-1">
          <NumberTicker value={value} format={format} />
        </div>
      )}
      {delta != null && !loading && (
        <div className={cn("ds-kpi-delta mt-1", deltaKind)}>
          {deltaKind === "up" ? "▲ " : deltaKind === "down" ? "▼ " : ""}
          {delta}
          {deltaLabel ? ` ${deltaLabel}` : ""}
        </div>
      )}
      {loading && <span className="ds-skeleton mt-2" style={{ width: "40%", height: 14 }} aria-hidden="true" />}
      {asOf && <div className="ds-asof mt-1">{asOf}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
