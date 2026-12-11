// Appointment detail — one booking, one decision. Shows the referral
// target date next to the scheduled date (and flags a slot booked after
// the target), the room, and the audit history. Edit (reschedule /
// room / specialist) follows the booking gate; status changes are
// admin-recorded only (Manager/Admin).
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { Callout, Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill, Timeline } from "@/components/design-system";
import { Avatar, PersonCell } from "@/components/avatar";
import { formatCalendarDate, formatDateTime } from "@/lib/dates";
import { ActionForm } from "@/components/action-form";
import { setAppointmentStatusAction, updateAppointmentAction } from "@/lib/actions";
import { getAppointmentDetail, listRooms, formatSlotTime } from "@/lib/services/appointments";
import { getEntityAuditEvents } from "@/lib/services/audit-history";

export const dynamic = "force-dynamic";

function statusPill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  if (status === "cancelled") return <StatusPill variant="neutral">Cancelled</StatusPill>;
  if (status === "no-show") return <StatusPill variant="warning">No-show</StatusPill>;
  return <StatusPill variant="info">Booked</StatusPill>;
}

export default async function AppointmentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireSession();
  const db = getDb();
  const { id } = await params;
  let detail;
  try {
    detail = await getAppointmentDetail(db, ctx, id);
  } catch {
    return <EmptyState title="You cannot view this appointment" body="This appointment belongs to another organisation or a clinic you do not have access to." />;
  }
  if (!detail) notFound();
  const { referral, patient } = detail;
  const history = await getEntityAuditEvents(db, ctx, "ClinicAppointmentReference", detail.id);
  const rooms = await listRooms(db, ctx, referral.facilityId);
  const whenValue = new Date(detail.scheduledAt.getTime() - detail.scheduledAt.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);

  return (
    <div>
      <PageHeader
        title={`${patient.displayName} → ${detail.specialistName}`}
        sub={`${referral.referenceNo} · ${formatDateTime(detail.scheduledAt)} · ${detail.durationMinutes} minutes`}
        action={<Link href="/app/appointments" className="text-sm font-semibold text-accent">← Booking diary</Link>}
      />

      <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              {statusPill(detail.status)}
              {detail.pastTarget ? <StatusPill variant="warning">After the referral target date</StatusPill> : null}
            </div>
            <dl className="mt-3 space-y-2 text-sm">
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Patient</dt><dd className="font-semibold"><PersonCell name={patient.displayName} size={28} />{patient.ageYears != null ? ` · ${patient.ageYears} years old` : ""}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Specialist</dt><dd className="font-semibold">{detail.specialistName}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">When</dt><dd className="font-semibold">{formatDateTime(detail.scheduledAt)} – {formatSlotTime(detail.endsAt)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Length</dt><dd>{detail.durationMinutes} minutes</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Room</dt><dd>{detail.room?.name ?? detail.location ?? "—"}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Clinic</dt><dd>{detail.facilityName}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Referral</dt><dd><Link href={`/app/clinics/referrals/${referral.id}`} className="font-semibold text-accent">{referral.referenceNo}</Link></dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Referral target date</dt><dd className="font-semibold">{formatCalendarDate(referral.targetDate)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Booked by</dt><dd>{detail.createdAt ? formatDateTime(detail.createdAt) : "—"}</dd></div>
            </dl>
            {detail.pastTarget ? (
              <div className="mt-3">
                <Callout tone="warn">
                  This slot sits after the referral&apos;s target date ({formatCalendarDate(referral.targetDate)}) — the
                  referral is already past its follow-up target. The booking still stands; the referral&apos;s SLA shows
                  overdue on the referral page.
                </Callout>
              </div>
            ) : null}
            <p className="mt-3 text-xs text-ink-2">
              This diary coordinates bookings. HealthOS is not the clinical record — it never books into an EMR or
              scheduling system, and it never changes a clinical record.
            </p>
          </Card>

          {detail.canBook && detail.status === "booked" ? (
            <Card className="p-4">
              <h2 className="text-h2">Change this appointment</h2>
              <div className="mt-3">
                <ActionForm action={updateAppointmentAction} submitLabel="Save changes" pendingLabel="Saving…">
                  <input type="hidden" name="id" value={detail.id} />
                  <label htmlFor="edit-specialist" className="hos-label">Specialist</label>
                  <input id="edit-specialist" name="specialistName" defaultValue={detail.specialistName} className="hos-field mb-2" />
                  <label htmlFor="edit-when" className="hos-label">Date and time</label>
                  <input id="edit-when" name="scheduledAt" type="datetime-local" defaultValue={whenValue} className="hos-field mb-2" />
                  <label htmlFor="edit-duration" className="hos-label">Length</label>
                  <select id="edit-duration" name="durationMinutes" defaultValue={String(detail.durationMinutes)} className="hos-field mb-2">
                    <option value="15">15 minutes</option>
                    <option value="30">30 minutes</option>
                    <option value="45">45 minutes</option>
                    <option value="60">60 minutes</option>
                  </select>
                  <label htmlFor="edit-room" className="hos-label">Room</label>
                  <select id="edit-room" name="locationId" defaultValue={detail.room?.id ?? ""} className="hos-field mb-2">
                    <option value="">No room — free text below</option>
                    {rooms.map((room) => (
                      <option key={room.id} value={room.id}>{room.name}</option>
                    ))}
                  </select>
                  <label htmlFor="edit-location" className="hos-label">Location (when no room)</label>
                  <input id="edit-location" name="location" defaultValue={detail.room ? "" : (detail.location ?? "")} className="hos-field mb-2" />
                  <p className="mb-2 text-xs text-ink-2">Moving the slot re-checks it against the same specialist, room and patient — a clash is refused with a plain-words message.</p>
                </ActionForm>
              </div>
            </Card>
          ) : null}

          {detail.status === "booked" ? (
            <Card className="p-4">
              <h2 className="text-h2">Mark this appointment</h2>
              {detail.canManageStatus ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  <ActionForm action={setAppointmentStatusAction} submitLabel="Mark completed" pendingLabel="Saving…">
                    <input type="hidden" name="id" value={detail.id} />
                    <input type="hidden" name="status" value="completed" />
                  </ActionForm>
                  <ActionForm action={setAppointmentStatusAction} submitLabel="Mark no-show" pendingLabel="Saving…">
                    <input type="hidden" name="id" value={detail.id} />
                    <input type="hidden" name="status" value="no-show" />
                  </ActionForm>
                  <ActionForm
                    action={setAppointmentStatusAction}
                    submitLabel="Cancel appointment"
                    pendingLabel="Cancelling…"
                    tone="danger"
                    confirm={{
                      title: "Cancel this appointment?",
                      confirmLabel: "Cancel appointment",
                      body: <p>Cancelling frees the specialist, the room and the patient for that time. The cancelled booking stays visible in the diary.</p>,
                    }}
                  >
                    <input type="hidden" name="id" value={detail.id} />
                    <input type="hidden" name="status" value="cancelled" />
                  </ActionForm>
                </div>
              ) : (
                <p className="mt-2 text-sm text-ink-2">Only a Facility Manager or Organization Admin can mark an appointment completed, cancelled or no-show.</p>
              )}
            </Card>
          ) : detail.status === "cancelled" && detail.canManageStatus ? (
            <Card className="p-4">
              <h2 className="text-h2">Re-book this appointment</h2>
              <div className="mt-3">
                <ActionForm action={setAppointmentStatusAction} submitLabel="Re-book (back to booked)" pendingLabel="Saving…">
                  <input type="hidden" name="id" value={detail.id} />
                  <input type="hidden" name="status" value="booked" />
                </ActionForm>
                <p className="mt-2 text-xs text-ink-2">Re-booking does not re-check the slot — if the time is taken now, change the appointment first, then re-book.</p>
              </div>
            </Card>
          ) : null}

          <Card className="p-4">
            <h2 className="text-h2">History — what happened, and who did it</h2>
            {history.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No history yet.</p>
            ) : (
              <div className="mt-3">
                <Timeline
                  items={history.map((e) => ({
                    id: e.id,
                    time: formatDateTime(e.createdAt),
                    title: e.action,
                    detail: e.actor?.name ?? "System",
                  }))}
                />
              </div>
            )}
            <p className="mt-3 text-sm">
              <Link href="/app/audit" className="font-semibold text-accent">See the full audit log →</Link>
            </p>
          </Card>
        </div>

        <aside className="min-w-0">
          <Card className="p-4">
            <h2 className="text-h2">Details</h2>
            <dl className="mt-3 space-y-3 text-sm">
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Status</dt><dd>{statusPill(detail.status)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Referral target</dt><dd className="font-semibold">{formatCalendarDate(referral.targetDate)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Referred by</dt><dd>{referral.referringPhysician}</dd></div>
              <div>
                <dt className="text-ink-2">Reason</dt>
                <dd className="mt-1">{referral.reason}</dd>
              </div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Booked</dt><dd>{formatDateTime(detail.createdAt)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-ink-2">Last changed</dt><dd>{formatDateTime(detail.updatedAt)}</dd></div>
            </dl>
            <p className="mt-4 border-t border-border pt-3 text-xs text-ink-2">
              Referral records are admin coordination, not a clinical record — the source system stays authoritative.
            </p>
            <p className="mt-2 text-sm">
              <Link href={`/app/clinics/referrals/${referral.id}`} className="font-semibold text-accent">Open the referral →</Link>
            </p>
          </Card>
          <Card className="mt-4 p-4">
            <h2 className="text-h2">People</h2>
            <div className="mt-2 flex flex-wrap gap-2">
              <span className="inline-flex items-center gap-2 rounded-full border border-border px-2 py-1 text-sm">
                <Avatar name={patient.displayName} size={24} /> {patient.displayName}
              </span>
              <span className="inline-flex items-center gap-2 rounded-full border border-border px-2 py-1 text-sm">
                <Avatar name={detail.specialistName} size={24} /> {detail.specialistName}
              </span>
            </div>
          </Card>
        </aside>
      </div>
    </div>
  );
}
