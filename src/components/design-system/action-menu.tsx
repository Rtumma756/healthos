// ActionMenu — custom (brief §6: buttons and action menus). Buttons
// already exist at app level (PrimaryButton / SecondaryButton in
// src/components/ui.tsx), so no second Button component is created
// here — this is the missing half: the overflow / row action menu.
// Button + popover list; Escape or an outside click closes it; focus
// moves to the first item on open. Destructive items are labelled in
// text as well as colour.
"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "./cn";

export interface ActionMenuItem {
  id: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  destructive?: boolean;
}

export function ActionMenu({
  label,
  items,
  className,
}: {
  /** Trigger label, e.g. "Actions" or "More". */
  label: string;
  items: ActionMenuItem[];
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const firstItemRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    firstItemRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onPointer = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onPointer);
    };
  }, [open ]);

  return (
    <div ref={rootRef} className={cn("ds-menu", className)}>
      <button
        type="button"
        className="ds-btn ds-btn-secondary"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {label} <span aria-hidden="true">▾</span>
      </button>
      {open ? (
        <ul className="ds-menu-list" role="menu" aria-label={label}>
          {items.map((item, i) => (
            <li key={item.id} role="none">
              <button
                ref={i === 0 ? firstItemRef : undefined}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                className={cn("ds-menu-item", item.destructive && "ds-menu-item-danger")}
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
