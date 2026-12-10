// Timeline — custom (brief §6: calendars and timelines). No timeline
// component existed in the registry or the app. Vertical event list:
// a dot on a rail, a time label, a title, optional detail. Status is
// always a text pill (StatusPill), never colour alone — the dot colour
// is decoration only.
import type { ReactNode } from "react";
import { StatusPill, type StatusVariant } from "./status-pill";
import { cn } from "./cn";

export interface TimelineItem {
  id: string;
  /** Time label, e.g. "09:30" or "Dec 10, 2026". */
  time: string;
  title: ReactNode;
  detail?: ReactNode;
  status?: StatusVariant;
  /** Text for the status pill — required when `status` is set. */
  statusLabel?: string;
}

export function Timeline({ items, className }: { items: TimelineItem[]; className?: string }) {
  if (items.length === 0) {
    return <p className="ds-timeline-empty">No events yet.</p>;
  }
  return (
    <ol className={cn("ds-timeline", className)}>
      {items.map((item) => (
        <li key={item.id} className="ds-timeline-item">
          <span
            className={cn("ds-timeline-dot", item.status ? `ds-timeline-dot-${item.status}` : undefined)}
            aria-hidden="true"
          />
          <div className="ds-timeline-content">
            <div className="ds-timeline-head">
              <span className="ds-timeline-time">{item.time}</span>
              {item.status && item.statusLabel ? (
                <StatusPill variant={item.status}>{item.statusLabel}</StatusPill>
              ) : null}
            </div>
            <div className="ds-timeline-title">{item.title}</div>
            {item.detail ? <div className="ds-timeline-detail">{item.detail}</div> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
