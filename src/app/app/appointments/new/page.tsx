// Book an appointment — from the diary or from a referral detail page.
// An appointment belongs to a referral (referralId). Pick the referral
// first (GET reload), then the form shows that referral's specialist,
// its clinic's rooms, and the bookings already on the chosen day — so a
// clash is visible before saving. The server still blocks a double
// booking (same specialist / room / patient, overlapping times) with a
// plain-words message.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { Callout, Card, EmptyState, PageHeader } from "@/components/ui";
import { ActionForm } from "@/components/action-form";
import { formatCalendarDate } from "@/lib/dates";
import { createAppointmentAction } from "@/lib/actions";
import { getReferralDetail, listReferrals } from "@/lib/services/referrals";
import {
  formatSlotTime,
  listAppointments,
  listRooms,
  parseDiaryDate,
  todayToronto,
} from "@/lib/services/appointments";

export const dynamic = "force-dynamic";

export default async function NewAppointmentPage({
  searchParams,
}: {
  searchParams?: Promise<{ referralId?: string; date?: string }>;
}) {
  const ctx = await requireSession();
  const db = getDb();
  const params = (await searchParams) ?? {};
  const referralId = (params.referralId ?? "").trim();
  const date = parseDiaryDate(params.date) ?? todayToronto();
  const canBook =
    hasPermission(ctx.user.roles, "referrals", "read") && hasPermission(ctx.user.roles, "tasks", "create");

  if (!canBook) {
    return (
      <EmptyState
        title="You cannot book appointments"
        body="Booking needs referrals.read and tasks.create — Reception, Clinician, Care Staff, a Facility Manager or an Organization Admin can do this."
      />
    );
  }

  const openReferrals = await listReferrals(db, ctx, { status: "open" });
  if (openReferrals.length === 0) {
    return (
      <EmptyState
        title="No open referrals to book from"
        body="An appointment belongs to a referral. Create a referral record first — upload a referral letter and a Facility Manager or Organization Admin verifies it and creates the record."
        action={<Link href="/app/clinics" className="font-semibold text-accent">Go to Clinic Operations →</Link>}
      />
    );
  }

  let detail: Awaited<ReturnType<typeof getReferralDetail>> | null = null;
  if (referralId) {
    try {
      detail = await getReferralDetail(db, ctx, referralId);
    } catch {
      detail = null;
    }
  }
  const referral = detail?.referral;
  const rooms = referral ? await listRooms(db, ctx, referral.facilityId) : [];
  const dayBookings = referral
    ? (await listAppointments(db, ctx, { view: "day", date, facilityId: referral.facilityId })).rows
    : [];

  return (
    <div>
      <PageHeader
        title="Book appointment"
        sub="Pick the referral, the time and the room. A clash with the same specialist, room or patient is blocked before it is saved."
        action={<Link href={`/app/appointments?view=day&date=${date}`} className="text-sm font-semibold text-accent">← Back to the diary</Link>}
      />
      <div className="mb-4">
        <Callout tone="info">
          This diary coordinates bookings. HealthOS is not the clinical record — it never books into an EMR or
          scheduling system, and it never changes a clinical record.
        </Callout>
      </div>

      <Card className="p-4">
        <form method="get" className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-64">
            <label htmlFor="pick-referral" className="hos-label">Referral</label>
            <select id="pick-referral" name="referralId" defaultValue={referralId} className="hos-field">
              <option value="">Choose a referral…</option>
              {openReferrals.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.patientName} → {r.referredTo} ({r.referenceNo})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="pick-date" className="hos-label">Day</label>
            <input id="pick-date" name="date" type="date" defaultValue={date} className="hos-field" />
          </div>
          <button type="submit" className="inline-flex min-h-12 cursor-pointer items-center justify-center rounded-md border border-border bg-white px-4 py-2 text-sm font-semibold text-ink hover:bg-muted-surface">
            Show this referral
          </button>
        </form>
      </Card>

      {referral && detail ? (
        <Card className="mt-4 p-4">
          <h2 className="text-h2">
            {detail.patient.displayName} → {referral.referredTo}
          </h2>
          <p className="mt-1 text-sm text-ink-2">
            {referral.referenceNo} · referral target date {formatCalendarDate(referral.targetDate)}
            {" · "}
            <Link href={`/app/clinics/referrals/${referral.id}`} className="font-semibold text-accent">Open the referral →</Link>
          </p>
          <div className="mt-4">
            <ActionForm action={createAppointmentAction} submitLabel="Book appointment" pendingLabel="Booking…">
              <input type="hidden" name="referralId" value={referral.id} />
              <label htmlFor="new-specialist" className="hos-label">Specialist</label>
              <input id="new-specialist" name="specialistName" defaultValue={referral.referredTo} className="hos-field mb-2" />
              <label htmlFor="new-when" className="hos-label">Date and time</label>
              <input id="new-when" name="scheduledAt" type="datetime-local" defaultValue={`${date}T09:00`} className="hos-field mb-2" />
              <label htmlFor="new-duration" className="hos-label">Length</label>
              <select id="new-duration" name="durationMinutes" defaultValue="30" className="hos-field mb-2">
                <option value="15">15 minutes</option>
                <option value="30">30 minutes</option>
                <option value="45">45 minutes</option>
                <option value="60">60 minutes</option>
              </select>
              <label htmlFor="new-room" className="hos-label">Room</label>
              <select id="new-room" name="locationId" defaultValue="" className="hos-field mb-2">
                <option value="">No room — free text below</option>
                {rooms.map((room) => (
                  <option key={room.id} value={room.id}>{room.name}</option>
                ))}
              </select>
              <label htmlFor="new-location" className="hos-label">Location (optional, when no room)</label>
              <input id="new-location" name="location" placeholder="Clinic address or room, e.g. Riverside Clinic — Cardiology" className="hos-field mb-2" />
              <p className="mb-2 text-xs text-ink-2">
                A room is checked against other bookings in that room; a free-text location is not. Pick a room when the
                appointment sits in one.
              </p>
            </ActionForm>
          </div>
          <div className="mt-4 border-t border-border pt-3">
            <h3 className="text-sm font-semibold">Already booked that day — {formatCalendarDate(new Date(date + "T00:00:00Z"))}</h3>
            {dayBookings.length === 0 ? (
              <p className="mt-1 text-sm text-ink-2">Nothing booked at this clinic that day — every slot is free.</p>
            ) : (
              <ul className="mt-2 space-y-1 text-sm">
                {dayBookings.map((b) => (
                  <li key={b.id}>
                    {formatSlotTime(b.scheduledAt)} – {formatSlotTime(b.endsAt)} · {b.patientName} · {b.specialistName}
                    {b.roomName ? ` · ${b.roomName}` : b.location ? ` · ${b.location}` : ""}
                    {" · "}
                    <Link href={`/app/appointments/${b.id}`} className="font-semibold text-accent">{b.status}</Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      ) : referralId ? (
        <Card className="mt-4 p-4">
          <p className="text-sm text-ink-2">That referral does not exist, is closed, or belongs to a clinic you do not have access to. Choose another referral above.</p>
        </Card>
      ) : (
        <Card className="mt-4 p-4">
          <p className="text-sm text-ink-2">Choose a referral above — the booking form appears with that referral&apos;s specialist and rooms.</p>
        </Card>
      )}
    </div>
  );
}
