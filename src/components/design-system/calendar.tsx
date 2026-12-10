// MonthCalendar — custom (brief §6: calendars and timelines). No
// calendar component existed in the registry or the app; this is
// foundation for a future scheduling screen (there is currently no
// scheduling route — see ROUTE-INVENTORY.md §3). Presentational month
// grid: prev/next month, today outlined, selected day filled, markers
// (dots + counts) for days that carry events. Dates are ISO
// (YYYY-MM-DD); weeks start Sunday (en-CA). No animation, so no
// reduced-motion handling is needed.
"use client";

import { useMemo, useState } from "react";
import { cn } from "./cn";

export interface CalendarMarker {
  /** Short label read by screen readers, e.g. "2 handovers". */
  label: string;
  count?: number;
}

function toISO(y: number, m: number, d: number): string {
  return `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function MonthCalendar({
  initialYear,
  initialMonth,
  selected,
  markers = {},
  onSelect,
  className,
}: {
  /** 0-based month, e.g. 11 = December. Defaults to today. */
  initialYear?: number;
  initialMonth?: number;
  /** Selected day as YYYY-MM-DD. */
  selected?: string;
  /** Markers keyed by YYYY-MM-DD. */
  markers?: Record<string, CalendarMarker>;
  onSelect?: (isoDate: string) => void;
  className?: string;
}) {
  const today = new Date();
  const [view, setView] = useState(() => ({
    y: initialYear ?? today.getFullYear(),
    m: initialMonth ?? today.getMonth(),
  }));
  const todayISO = toISO(today.getFullYear(), today.getMonth(), today.getDate());
  const monthLabel = useMemo(
    () => new Date(view.y, view.m, 1).toLocaleDateString("en-CA", { month: "long", year: "numeric" }),
    [view],
  );

  const days: (string | null)[] = useMemo(() => {
    const first = new Date(view.y, view.m, 1).getDay();
    const count = new Date(view.y, view.m + 1, 0).getDate();
    const cells: (string | null)[] = Array.from({ length: first }, () => null);
    for (let d = 1; d <= count; d++) cells.push(toISO(view.y, view.m, d));
    return cells;
  }, [view]);

  const shift = (delta: number) =>
    setView((v) => {
      const d = new Date(v.y, v.m + delta, 1);
      return { y: d.getFullYear(), m: d.getMonth() };
    });

  return (
    <div className={cn("ds-calendar", className)}>
      <div className="ds-cal-head">
        <button type="button" className="ds-btn ds-btn-secondary ds-cal-nav" onClick={() => shift(-1)} aria-label="Previous month">
          ‹
        </button>
        <h3 className="ds-cal-title" aria-live="polite">
          {monthLabel}
        </h3>
        <button type="button" className="ds-btn ds-btn-secondary ds-cal-nav" onClick={() => shift(1)} aria-label="Next month">
          ›
        </button>
      </div>
      <div className="ds-cal-grid" role="grid" aria-label={monthLabel}>
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
          <span key={d} className="ds-cal-weekday" role="columnheader">
            {d}
          </span>
        ))}
        {days.map((iso, i) =>
          iso === null ? (
            <span key={`blank-${i}`} className="ds-cal-day ds-cal-day-blank" aria-hidden="true" />
          ) : (
            (() => {
              const marker = markers[iso];
              const isSelected = iso === selected;
              const isToday = iso === todayISO;
              return (
                <button
                  key={iso}
                  type="button"
                  role="gridcell"
                  aria-label={`${iso}${marker ? ` — ${marker.label}` : ""}${isSelected ? " — selected" : ""}`}
                  aria-pressed={isSelected}
                  onClick={() => onSelect?.(iso)}
                  className={cn(
                    "ds-cal-day",
                    isSelected && "ds-cal-day-selected",
                    isToday && "ds-cal-day-today",
                    marker && "ds-cal-day-marked",
                  )}
                >
                  <span>{Number(iso.slice(-2))}</span>
                  {marker ? (
                    <span className="ds-cal-marker" aria-hidden="true">
                      {marker.count !== undefined ? marker.count : "•"}
                    </span>
                  ) : null}
                </button>
              );
            })()
          ),
        )}
      </div>
    </div>
  );
}
