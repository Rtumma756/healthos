// Booking diary — Dec 10, 2026. The user reversed the Phase 3
// record-only decision for appointments: the diary holds the clinic's
// own bookings (day / week / month) over ClinicAppointmentReference
// rows, filterable by facility and specialist, with room availability
// on the day view. Reuses the Stage A MonthCalendar registry component
// for the month view. Single toolbar row (ADO pattern), no stats strip,
// 390px with no horizontal overflow (W2/P5). Boundary, stated plainly
// on the page: HealthOS is NOT the clinical record — the diary
// coordinates bookings; it never books into an EMR or scheduling
// system and never changes a clinical record.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Callout, Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill } from "@/components/design-system";
import { formatCalendarDate, formatDateTime } from "@/lib/dates";
import {
  dayRoomAvailability,
  diaryRange,
  formatSlotTime,
  listAppointments,
  parseDiaryDate,
  todayToronto,
  type DiaryView,
} from "@/lib/services/appointments";
import { DiaryMonth } from "./diary-month";

export const dynamic = "force-dynamic";

function statusPill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  if (status === "cancelled") return <StatusPill variant="neutral">Cancelled</StatusPill>;
  if (status === "no-show") return <StatusPill variant="warning">No-show</StatusPill>;
  return <StatusPill variant="info">Booked</StatusPill>;
}

function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function addMonthIso(iso: string, delta: number): string {
  const [y, m] = iso.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

function shiftDate(view: DiaryView, date: string, delta: number): string {
  if (view === "week") return addDaysIso(date, delta * 7);
  if (view === "month") return addMonthIso(date, delta);
  return addDaysIso(date, delta);
}

function viewHref(view: DiaryView, date: string, params: URLSearchParams): string {
  const p = new URLSearchParams(params);
  p.set("view", view);
  p.set("date", date);
  return `/app/appointments?${p.toString()}`;
}

export default async function AppointmentsPage({
  searchParams,
}: {
  searchParams?: Promise<{ view?: string; date?: string; q?: string; facility?: string; status?: string }>;
}) {
  const ctx = await requireSession();
  const db = getDb();
  const params = (await searchParams) ?? {};
  const view: DiaryView = params.view === "week" || params.view === "month" ? params.view : "day";
  const date = parseDiaryDate(params.date) ?? todayToronto();
  const q = (params.q ?? "").trim();
  const status = ["booked", "completed", "cancelled", "no-show"].includes(params.status ?? "") ? params.status! : "";
  const allowed = await facilityIdsFor(db, ctx);
  const facilityFilter = params.facility && allowed.includes(params.facility) ? params.facility : "";
  const facilities = await db.facility.findMany({
    where: { organizationId: ctx.user.organizationId, id: { in: allowed }, kind: "clinic" },
    orderBy: { name: "asc" },
  });
  const canRead = hasPermission(ctx.user.roles, "referrals", "read");
  const canBook =
    hasPermission(ctx.user.roles, "referrals", "read") && hasPermission(ctx.user.roles, "tasks", "create");

  if (!canRead) {
    return (
      <EmptyState
        title="You cannot view the booking diary"
        body="Your role does not allow reading referrals. Ask your Organization Admin if you need access."
      />
    );
  }

  const { rows, range } = await listAppointments(db, ctx, {
    view,
    date,
    facilityId: facilityFilter || undefined,
    q: q || undefined,
    status: status || undefined,
  });
  const filtered = q || status || facilityFilter;
  const query = new URLSearchParams();
  if (q) query.set("q", q);
  if (facilityFilter) query.set("facility", facilityFilter);
  if (status) query.set("status", status);
  const prevDate = shiftDate(view, range.startDate, -1);
  const nextDate = shiftDate(view, range.startDate, 1);
  const today = todayToronto();

  // Room availability on the day view: the one facility in scope, or
  // the facility the user picked. Without a single facility, the page
  // says so instead of guessing.
  const roomFacilityId =
    view === "day" ? facilityFilter || (facilities.length === 1 ? facilities[0].id : "") : "";
  const roomAvailability = roomFacilityId
    ? await dayRoomAvailability(db, ctx, roomFacilityId, date)
    : null;

  const markers: Record<string, { label: string; count: number }> = {};
  if (view === "month") {
    for (const r of rows) {
      const key = r.scheduledAt.toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
      markers[key] = { label: `${(markers[key]?.count ?? 0) + 1} appointments`, count: (markers[key]?.count ?? 0) + 1 };
    }
  }
  const selectedDayRows = view === "month" ? rows.filter((r) => r.scheduledAt.toLocaleDateString("en-CA", { timeZone: "America/Toronto" }) === date) : rows;

  return (
    <div>
      <PageHeader
        title="Booking diary"
        sub="The clinic's own appointment diary — day, week or month — with rooms and double-booking checks."
        action={canBook ? <Link href={`/app/appointments/new?date=${date}`} className="text-sm font-semibold text-accent">Book appointment →</Link> : undefined}
      />
      <div className="mb-4">
        <Callout tone="info">
          This diary coordinates bookings. HealthOS is not the clinical record — it never books into an EMR or
          scheduling system, and it never changes a clinical record. Times are shown in Toronto time.
        </Callout>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex gap-2" role="tablist" aria-label="Diary view">
          {(["day", "week", "month"] as DiaryView[]).map((v) => (
            <Link
              key={v}
              href={viewHref(v, date, query)}
              role="tab"
              aria-selected={view === v}
              className={
                view === v
                  ? "inline-flex min-h-12 items-center rounded-full border border-accent bg-accent px-3 py-1.5 text-sm font-semibold text-white"
                  : "inline-flex min-h-12 items-center rounded-full border border-border bg-white px-3 py-1.5 text-sm font-semibold text-ink hover:bg-muted-surface"
              }
            >
              {v === "day" ? "Day" : v === "week" ? "Week" : "Month"}
            </Link>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <Link href={viewHref(view, prevDate, query)} className="inline-flex min-h-12 items-center rounded-md border border-border bg-white px-3 py-2 text-sm font-semibold" aria-label="Previous">
            ‹ Prev
          </Link>
          <span className="text-sm font-semibold" aria-live="polite">{range.label}</span>
          <Link href={viewHref(view, nextDate, query)} className="inline-flex min-h-12 items-center rounded-md border border-border bg-white px-3 py-2 text-sm font-semibold" aria-label="Next">
            Next ›
          </Link>
          {date !== today ? (
            <Link href={viewHref(view, today, query)} className="text-sm font-semibold text-accent">Today</Link>
          ) : null}
        </div>
      </div>

      {/* Single toolbar row (ADO pattern): search + filters + count. The
          view/date ride along as hidden fields so a search never resets
          the diary to today. */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <form method="get" className="flex min-w-0 flex-1 flex-wrap items-center gap-2" role="search">
          <input type="hidden" name="view" value={view} />
          <input type="hidden" name="date" value={date} />
          <input
            type="search"
            name="q"
            defaultValue={q}
            placeholder="Search by patient, specialist or reference…"
            aria-label="Search"
            className="min-h-12 min-w-0 flex-1 basis-full rounded-md border border-border bg-white px-3 py-2 text-sm min-[840px]:basis-44"
          />
          {facilities.length > 1 ? (
            <select name="facility" defaultValue={facilityFilter} aria-label="Facility" className="min-h-12">
              <option value="">All clinics</option>
              {facilities.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          ) : null}
          <select name="status" defaultValue={status} aria-label="Status" className="min-h-12">
            <option value="">All statuses</option>
            <option value="booked">Booked</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
            <option value="no-show">No-show</option>
          </select>
          <button type="submit" className="inline-flex min-h-12 cursor-pointer items-center justify-center rounded-md border border-border bg-white px-3 py-2 text-sm font-semibold text-ink hover:bg-muted-surface">
            Search
          </button>
        </form>
        <span className="ml-auto text-sm text-ink-2">
          {rows.length} {rows.length === 1 ? "appointment" : "appointments"}
        </span>
        {filtered ? (
          <a href={viewHref(view, date, new URLSearchParams())} className="text-sm font-semibold text-accent">Clear</a>
        ) : null}
      </div>

      {view === "month" ? (
        <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
          <Card className="p-4">
            <DiaryMonth
              selected={date}
              markers={markers}
              queryString={query.toString()}
            />
            <p className="mt-3 text-sm text-ink-2">Dots mark days with appointments — pick a day to see its bookings.</p>
          </Card>
          <div className="min-w-0">
            <h2 className="text-h2">{formatCalendarDate(new Date(date + "T00:00:00Z"))}</h2>
            {selectedDayRows.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">
                Nothing booked this day
                {canBook ? (
                  <>
                    {" — "}
                    <Link href={`/app/appointments/new?date=${date}`} className="font-semibold text-accent">book an appointment</Link>.
                  </>
                ) : (
                  "."
                )}
              </p>
            ) : (
              <ul className="mt-2 space-y-2">
                {selectedDayRows.map((r) => (
                  <li key={r.id} className="rounded-lg border border-border p-3 text-sm">
                    <Link href={`/app/appointments/${r.id}`} className="font-semibold text-ink hover:text-accent">
                      {formatSlotTime(r.scheduledAt)} – {formatSlotTime(r.endsAt)} · {r.patientName}
                    </Link>
                    <span className="block text-xs text-ink-2">
                      {r.specialistName}
                      {r.roomName ? ` · ${r.roomName}` : r.location ? ` · ${r.location}` : ""} · {r.referenceNo}
                    </span>
                    <span className="mt-1 block">{statusPill(r.status)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : view === "week" ? (
        <WeekView rows={rows} range={range} query={query} canBook={canBook} />
      ) : (
        <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0">
            {rows.length === 0 ? (
              <EmptyState
                title="Nothing booked this day"
                body={
                  filtered
                    ? "Nothing matches this search or filter. Clear it to see every booking."
                    : "No appointments yet for this day — book the first one to get the diary started."
                }
                action={
                  canBook && !filtered ? (
                    <Link href={`/app/appointments/new?date=${date}`} className="font-semibold text-accent">Book appointment →</Link>
                  ) : undefined
                }
              />
            ) : (
              <Card className="p-4">
                <table className="hos-responsive w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-ink-2">
                      <th className="py-2 pr-2 font-semibold">Time</th>
                      <th className="py-2 pr-2 font-semibold">Patient</th>
                      <th className="py-2 pr-2 font-semibold">Specialist</th>
                      <th className="py-2 pr-2 font-semibold">Room</th>
                      <th className="py-2 font-semibold">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} className="border-b border-border last:border-0">
                        <td data-label="Time" className="py-2 pr-2 font-semibold">
                          <Link href={`/app/appointments/${r.id}`} className="text-ink hover:text-accent">
                            {formatSlotTime(r.scheduledAt)} – {formatSlotTime(r.endsAt)}
                          </Link>
                          {r.pastTarget ? <span className="block text-xs font-normal text-ink-2">After the referral target date ({formatCalendarDate(r.targetDate)})</span> : null}
                        </td>
                        <td data-label="Patient" className="py-2 pr-2">
                          <Link href={`/app/clinics/referrals/${r.referralId}`} className="font-semibold text-ink hover:text-accent">
                            {r.patientName}
                          </Link>
                          <span className="block text-xs text-ink-2">{r.referenceNo}</span>
                        </td>
                        <td data-label="Specialist" className="py-2 pr-2">{r.specialistName}</td>
                        <td data-label="Room" className="py-2 pr-2">
                          {r.roomName ?? r.location ?? "—"}
                          <span className="block text-xs text-ink-2">{r.facilityName}</span>
                        </td>
                        <td data-label="Status" className="py-2">{statusPill(r.status)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            )}
          </div>
          <aside className="min-w-0">
            <Card className="p-4">
              <h2 className="text-h2">Room availability — {formatCalendarDate(new Date(date + "T00:00:00Z"))}</h2>
              {roomAvailability === null ? (
                <p className="mt-2 text-sm text-ink-2">Choose a clinic above to see which rooms are free today.</p>
              ) : roomAvailability.length === 0 ? (
                <p className="mt-2 text-sm text-ink-2">No rooms are set up for this clinic yet — add rooms on the Locations page.</p>
              ) : (
                <ul className="mt-3 space-y-3 text-sm">
                  {roomAvailability.map((room) => (
                    <li key={room.roomId}>
                      <span className="font-semibold">{room.roomName}</span>
                      {room.slots.length === 0 ? (
                        <span className="block text-xs text-ink-2">Free all day</span>
                      ) : (
                        <span className="block text-xs text-ink-2">
                          {room.slots.map((s) => `${formatSlotTime(s.from)} – ${formatSlotTime(s.to)} · ${s.specialistName}`).join(" · ")}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-3 text-xs text-ink-2">
                Rooms come from Locations (room / clinic-room). A room with a booking at your time blocks the slot.
              </p>
            </Card>
          </aside>
        </div>
      )}
      <p className="mt-4 text-xs text-ink-2">
        Booked {formatDateTime(new Date())} — times in Toronto time. Double bookings are blocked: the same specialist,
        the same room, or the same patient cannot hold two overlapping slots.
      </p>
    </div>
  );
}

function WeekView({
  rows,
  range,
  query,
  canBook,
}: {
  rows: Awaited<ReturnType<typeof listAppointments>>["rows"];
  range: ReturnType<typeof diaryRange>;
  query: URLSearchParams;
  canBook: boolean;
}) {
  const days: { iso: string; label: string; rows: typeof rows }[] = [];
  for (let i = 0; i < 7; i++) {
    const iso = addDaysIso(range.startDate, i);
    const d = new Date(iso + "T00:00:00Z");
    days.push({
      iso,
      label: d.toLocaleDateString("en-CA", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }),
      rows: rows.filter((r) => r.scheduledAt.toLocaleDateString("en-CA", { timeZone: "America/Toronto" }) === iso),
    });
  }
  return (
    <div className="grid gap-3 min-[840px]:grid-cols-7">
      {days.map((day) => (
        <Card key={day.iso} className="p-3">
          <h3 className="text-sm font-semibold">
            <Link href={viewHref("day", day.iso, query)} className="text-ink hover:text-accent">{day.label}</Link>
          </h3>
          {day.rows.length === 0 ? (
            <p className="mt-2 text-xs text-ink-2">
              Free
              {canBook ? (
                <>
                  {" · "}
                  <Link href={`/app/appointments/new?date=${day.iso}`} className="font-semibold text-accent">Book</Link>
                </>
              ) : null}
            </p>
          ) : (
            <ul className="mt-2 space-y-2">
              {day.rows.map((r) => (
                <li key={r.id} className="rounded-md border border-border p-2 text-xs">
                  <Link href={`/app/appointments/${r.id}`} className="font-semibold text-ink hover:text-accent">
                    {formatSlotTime(r.scheduledAt)} · {r.patientName}
                  </Link>
                  <span className="block text-ink-2">
                    {r.specialistName}
                    {r.roomName ? ` · ${r.roomName}` : ""}
                  </span>
                  <span className="mt-1 block">{statusPill(r.status)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ))}
    </div>
  );
}
