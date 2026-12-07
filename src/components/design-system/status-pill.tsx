// StatusPill — custom (proposal §3.5): shadcn Badge + tokens.
// Status with text always; never colour alone.
"use client";

import type { ReactNode } from "react";
import { cn } from "./cn";

export type StatusVariant = "success" | "warning" | "danger" | "info" | "neutral";

export function StatusPill({
  variant = "neutral",
  children,
  className,
}: {
  variant?: StatusVariant;
  children: ReactNode;
  className?: string;
}) {
  return <span className={cn("ds-pill", `ds-pill-${variant}`, className)}>{children}</span>;
}
