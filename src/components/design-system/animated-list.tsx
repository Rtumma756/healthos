// AnimatedList — Magic UI pattern (MIT), re-implemented in CSS.
// New items stagger in at 50ms/item, max 8 items, on mount only.
// Items beyond the first 8 enter instantly. Reduced motion: no stagger.
"use client";

import type { ReactNode } from "react";
import { cn } from "./cn";

export function AnimatedList({
  children,
  className,
}: {
  children: ReactNode[];
  className?: string;
}) {
  const items = Array.isArray(children) ? children : [children];
  return (
    <div className={cn(className)}>
      {items.map((child, i) => (
        <div
          key={i}
          className="ds-anim-item"
          style={{ ["--ds-i" as string]: Math.min(i, 7) }}
        >
          {child}
        </div>
      ))}
    </div>
  );
}
