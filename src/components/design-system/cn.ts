// shadcn-style cn() helper: clsx + tailwind-merge. The ONLY class-merging
// mechanism in the system (proposal §1.1). MIT (shadcn/ui).
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
