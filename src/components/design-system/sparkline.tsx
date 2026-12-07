// Sparkline — Tremor SparkLineChart visual language, hand-rolled
// SVG (proposal §5.3 fallback: simple sparklines stay hand-rolled;
// Recharts would add ~100 kB gzip for a line the app already draws
// in SVG). Draw-in 500ms on mount only; start -> end values are
// printed under the line (benchmark rule: every chart carries
// visible values). Reduced motion: full line instantly.
"use client";

import { useEffect, useState } from "react";
import { useReducedMotion } from "./use-reduced-motion";

export function Sparkline({
  points,
  width = 260,
  height = 48,
  format,
  ariaLabel,
}: {
  points: number[];
  width?: number;
  height?: number;
  format?: (n: number) => string;
  ariaLabel?: string;
}) {
  const reduced = useReducedMotion();
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(raf);
  }, []);
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const stepX = width / (points.length - 1);
  const coords = points.map((p, i) => [i * stepX, height - 4 - ((p - min) / span) * (height - 8)] as const);
  const d = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const len = Math.ceil(width * 1.5);
  const fmt = format ?? ((n: number) => String(n));
  return (
    <div>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={ariaLabel ?? `Trend from ${fmt(points[0])} to ${fmt(points[points.length - 1])}`}
        className="spark"
      >
        <path
          d={d}
          fill="none"
          stroke="var(--brand-accent)"
          strokeWidth={2}
          className={`ds-spark-path${mounted || reduced ? " is-in" : ""}`}
          style={{ ["--ds-draw-len" as string]: len }}
        />
      </svg>
      <div className="d-flex justify-content-between ds-asof">
        <span>{fmt(points[0])}</span>
        <span>{fmt(points[points.length - 1])}</span>
      </div>
    </div>
  );
}
