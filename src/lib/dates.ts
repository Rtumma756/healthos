// Shared date/time formatting — Phase 2 fix round.
//
// ONE place decides how a timestamp looks. The app runs on Vercel in
// UTC, but the organisation lives in America/Toronto (the seed org's
// `timezone` field), so every user-facing date+time renders in Toronto
// time. Before this helper, pages called
// `new Date(...).toLocaleString("en-CA")` with no timeZone and Vercel
// showed UTC — a task created at 1:25 p.m. EST read as 6:25 p.m.
//
// Three shapes, one rule each:
// - formatDateTime: a real instant (created, updated, started, audit
//   events, inbox "when") — date + time in America/Toronto.
// - formatDate: a real instant shown date-only (received date,
//   retention date, org/facility created date) — the Toronto calendar
//   day of that instant.
// - formatCalendarDate: a calendar date with no time of day (a task
//   due date). Due dates are stored as UTC midnight of the chosen day,
//   so they render in UTC — Toronto time would show the day before.
//
// Stored values never change here, and audit.ts keeps hashing
// toISOString — this helper is render-only.
export const ORG_TIME_ZONE = "America/Toronto";

type DateInput = Date | string | number | null | undefined;

function toDate(value: DateInput): Date | null {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Date + time of a real instant, in the organisation timezone. */
export function formatDateTime(value: DateInput): string {
  const d = toDate(value);
  if (!d) return "—";
  return d.toLocaleString("en-CA", { timeZone: ORG_TIME_ZONE });
}

/** Date-only of a real instant, in the organisation timezone. */
export function formatDate(value: DateInput): string {
  const d = toDate(value);
  if (!d) return "—";
  return d.toLocaleDateString("en-CA", { timeZone: ORG_TIME_ZONE });
}

/** Date-only of a UTC-midnight calendar date (task due dates). */
export function formatCalendarDate(value: DateInput): string {
  const d = toDate(value);
  if (!d) return "—";
  return d.toLocaleDateString("en-CA", { timeZone: "UTC" });
}
