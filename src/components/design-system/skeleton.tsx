// Skeleton — shadcn Skeleton pattern (MIT): a layout-preserving
// loading block. Static under reduced motion; never looks like a
// control (no pointer events, no button styling).
"use client";

import { cn } from "./cn";

export function Skeleton({
  className,
  style,
  label = "Loading",
}: {
  className?: string;
  style?: React.CSSProperties;
  label?: string;
}) {
  return <span className={cn("ds-skeleton", className)} style={style} role="status" aria-label={label} />;
}
