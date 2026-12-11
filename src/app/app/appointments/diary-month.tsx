// Month-view wrapper: the Stage A MonthCalendar registry component is
// a client component (it holds the viewed month in state); the diary
// page is a server component. This thin wrapper keeps the calendar's
// day-pick as a plain navigation to the same diary URL with the picked
// date, so the month view stays server-rendered and bookmarkable.
// NOTE: only serialisable props cross the server/client boundary —
// the href is built here from the query string, never passed in as a
// function (RSC forbids passing functions to client components).
"use client";

import { useRouter } from "next/navigation";
import { MonthCalendar, type CalendarMarker } from "@/components/design-system/calendar";

export function DiaryMonth({
  selected,
  markers,
  queryString,
}: {
  selected: string;
  markers: Record<string, CalendarMarker>;
  /** The diary's other filters as a URL query string (no view/date). */
  queryString: string;
}) {
  const router = useRouter();
  const [y, m] = selected.split("-").map(Number);
  const extra = queryString ? `&${queryString}` : "";
  return (
    <MonthCalendar
      initialYear={y}
      initialMonth={m - 1}
      selected={selected}
      markers={markers}
      onSelect={(iso) => router.push(`/app/appointments?view=month&date=${iso}${extra}`)}
    />
  );
}
