// BarList — Tremor BarList visual language, hand-rolled (same
// §5.3 fallback as Sparkline). Every row carries its visible value;
// the fill animates once on mount via transform: scaleX (transform
// only — no layout thrash). Reduced motion: full bars instantly.
"use client";

import { useEffect, useState } from "react";
import { useReducedMotion } from "./use-reduced-motion";

export interface BarListItem {
  label: string;
  /** 0–100 share of the max row (or of 100 when shares are %). */
  value: number;
  display: string;
}

export function BarList({ items }: { items: BarListItem[] }) {
  const reduced = useReducedMotion();
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(raf);
  }, []);
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div>
      {items.map((item) => (
        <div key={item.label} className="ds-bar-row">
          <div className="d-flex justify-content-between">
            <span className="ds-bar-label">{item.label}</span>
            <span className="ds-bar-value">{item.display}</span>
          </div>
          <div className="ds-bar-track" role="img" aria-label={`${item.label}: ${item.display}`}>
            <span
              className={`ds-bar-fill${mounted || reduced ? " is-in" : ""}`}
              style={{ transform: `scaleX(${(mounted || reduced ? item.value / max : 0).toFixed(4)})` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
