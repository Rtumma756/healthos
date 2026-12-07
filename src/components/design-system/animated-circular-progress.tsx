// Animated Circular Progress Bar — Magic UI pattern (MIT),
// re-implemented as plain SVG + CSS transition (no Motion runtime).
// Fills to the computed value once on mount (<= 1s); reduced motion
// renders the final fill instantly. The value is always printed as
// text in the centre — the ring is never the only signal.
"use client";

import { useEffect, useState } from "react";
import { useReducedMotion } from "./use-reduced-motion";

export function AnimatedCircularProgress({
  value,
  size = 120,
  strokeWidth = 10,
  label,
  caption,
}: {
  /** 0–100 */
  value: number;
  size?: number;
  strokeWidth?: number;
  /** Text in the centre (e.g. "75%") — always rendered. */
  label: string;
  caption?: string;
}) {
  const reduced = useReducedMotion();
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    // One rAF so the CSS transition runs from 0 to the value on mount.
    const raf = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(raf);
  }, []);
  const clamped = Math.max(0, Math.min(100, value));
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  const shown = reduced || !mounted ? clamped : 0;
  const offset = c - (shown / 100) * c;
  return (
    <div role="img" aria-label={caption ? `${label} — ${caption}` : label} style={{ width: size, flexShrink: 0 }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle className="ds-ring-track" cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={strokeWidth} />
        <circle
          className="ds-ring-fill"
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={strokeWidth}
          strokeDasharray={c}
          strokeDashoffset={reduced ? c - (clamped / 100) * c : offset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
        <text x="50%" y="50%" textAnchor="middle" dominantBaseline="central" className="ds-ring-value">{label}</text>
      </svg>
      {caption && <div className="ds-ring-caption" style={{ textAlign: "center" }}>{caption}</div>}
    </div>
  );
}
