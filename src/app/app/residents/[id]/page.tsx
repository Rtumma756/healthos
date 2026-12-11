// Resident detail — TEMPLATES.md W3 detail + the HealthOS right-side
// detail rail (ADO pattern). Left: the resident's linked records as
// read-only links to the existing pages (referrals + appointments for
// a clinic patient; observations + handovers for an LTC resident).
// Nothing else clinical. Right rail: the reference itself.
//
// BOUNDARY (Phase 3 §9.7, Phase 4 §4): name + room + age only. No
// date of birth, no health-card number, no chart number, no clinical
// fields. HealthOS is not the authoritative clinical record — the
// clinic or care home's own system holds the clinical record.
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { Callout, Card, EmptyState, PageHeader } from "@/components/ui";
import { Avatar } from "@/components/avatar";
import { StatusPill } from "@/components/design-system";
import { formatCalendarDate, formatDate, formatDateTime } from "@/lib/dates";
import { getResidentDetail, RESIDENTS_BOUNDARY_NOTE } from "@/lib/services/residents";

export const dynamic = "force-dynamic";

function referralPill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  if (status === "cancelled") return <StatusPill variant="neutral">Cancelled</StatusPill>;
  return <StatusPill variant="info">Open</StatusPill>;
}

function appointmentPill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  if (status === "cancelled") return <StatusPill variant="neutral">Cancelled</StatusPill>;
  if (status === "no-show") return <StatusPill variant="warning">No-show</StatusPill>;
  return <StatusPill variant="info">Booked</StatusPill>;
}

function observationPill(status: string) {
  if (status === "closed") return <StatusPill variant="success">Closed</StatusPill>;
  if (status === "reviewed") return <StatusPill variant="info">Reviewed</StatusPill>;
  return <StatusPill variant="warning">Needs review</StatusPill>;
}

function attentionPill(level: string) {
  if (level === "escalated") return <StatusPill variant="danger">Escalated</StatusPill>;
  if (level === "watch") return <StatusPill variant="warning">Watch</StatusPill>;
  return <StatusPill variant="neutral">Routine</StatusPill>;
}

function handoverPill(status: string) {
  if (status === "signed") return <StatusPill variant="success">Signed</StatusPill>;
  if (status === "compiled") return <StatusPill variant="warning">Compiled — not signed</StatusPill>;
  return <StatusPill variant="neutral">Draft</StatusPill>;
}

export default async function ResidentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireSession();
  const db = getDb();
  const { id } = await params;
  let detail;
  try {
    detail = await getResidentDetail(db, ctx, id);
  } catch {
    return (
      <EmptyState
        title="You cannot view this resident"
        body="This person belongs to another organisation or a facility you do not have access to."
      />
    );
  }
  if (!detail) notFound();

  const typeLabel = detail.kind === "clinic" ? "Clinic patient" : "LTC resident";
  const subParts = [
    typeLabel,
    detail.facilityName,
    ...(detail.roomLabel ? [detail.roomLabel] : []),
    detail.ageYears != null ? `Age ${detail.ageYears} years` : null,
  ].filter(Boolean);

  return (
    <div>
      <PageHeader
        title={detail.displayName}
        sub={subParts.join(" · ")}
        action={<Link href="/app/residents" className="text-sm font-semibold text-accent">← All residents</Link>}
      />
      <Callout tone="info">
        <span className="font-semibold">Not the clinical record. </span>
        {RESIDENTS_BOUNDARY_NOTE}
      </Callout>

      <div className="mt-4 grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          {detail.kind === "clinic" ? (
            <>
              <Card className="p-4">
                <h2 className="text-h2">Referrals</h2>
                {detail.referrals.length === 0 ? (
                  <p className="mt-2 text-sm text-ink-2">No referrals linked to this person yet.</p>
                ) : (
                  <ul className="mt-2 space-y-3">
                    {detail.referrals.map((r) => (
                      <li key={r.id} className="border-b border-border pb-3 last:border-0 last:pb-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={`/app/clinics/referrals/${r.id}`}
                            className="font-semibold text-ink hover:text-accent"
                          >
                            {r.referenceNo} — {r.referredTo}
                          </Link>
                          {referralPill(r.status)}
                        </div>
                        <p className="mt-1 text-sm text-ink-2">
                          {r.reason} · referred by {r.referringPhysician} ·{" "}
                          {formatCalendarDate(r.referralDate)}
                          {r.urgency === "urgent" ? " · Urgent" : ""}
                          {r.followUpsCount > 0
                            ? ` · ${r.followUpsCount} ${r.followUpsCount === 1 ? "follow-up" : "follow-ups"}`
                            : ""}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
              <Card className="p-4">
                <h2 className="text-h2">Appointments on record</h2>
                <p className="mt-1 text-sm text-ink-2">
                  Booked slots as reported by the specialist&apos;s office or the family —
                  HealthOS records them, it does not book them.
                </p>
                {detail.appointments.length === 0 ? (
                  <p className="mt-2 text-sm text-ink-2">No appointments on record for this person.</p>
                ) : (
                  <ul className="mt-2 space-y-3">
                    {detail.appointments.map((a) => (
                      <li key={a.id} className="border-b border-border pb-3 last:border-0 last:pb-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={`/app/clinics/referrals/${a.referralId}`}
                            className="font-semibold text-ink hover:text-accent"
                          >
                            {a.specialistName}
                          </Link>
                          {appointmentPill(a.status)}
                        </div>
                        <p className="mt-1 text-sm text-ink-2">
                          {formatDateTime(a.scheduledAt)}
                          {a.location ? ` · ${a.location}` : ""} · from {a.referralReferenceNo}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </>
          ) : (
            <>
              <Card className="p-4">
                <h2 className="text-h2">Observations</h2>
                {detail.observations.length === 0 ? (
                  <p className="mt-2 text-sm text-ink-2">No observations recorded for this resident yet.</p>
                ) : (
                  <ul className="mt-2 space-y-3">
                    {detail.observations.map((o) => (
                      <li key={o.id} className="border-b border-border pb-3 last:border-0 last:pb-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={`/app/ltc/observations/${o.id}`}
                            className="font-semibold text-ink hover:text-accent"
                          >
                            {o.topics.length > 0 ? o.topics.join(" · ") : "Observation"}
                          </Link>
                          {observationPill(o.status)}
                          {attentionPill(o.attentionLevel)}
                        </div>
                        <p className="mt-1 text-sm text-ink-2">
                          Recorded {formatDateTime(o.recordedAt)}
                          {o.flags.length > 0 ? ` · Flags: ${o.flags.join(", ")}` : ""}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
              <Card className="p-4">
                <h2 className="text-h2">Shift handovers</h2>
                {detail.handovers.length === 0 ? (
                  <p className="mt-2 text-sm text-ink-2">
                    No handovers mention this resident yet — handovers appear here when a compiled
                    handover lists one of their observations.
                  </p>
                ) : (
                  <ul className="mt-2 space-y-3">
                    {detail.handovers.map((h) => (
                      <li key={h.id} className="border-b border-border pb-3 last:border-0 last:pb-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={`/app/ltc/handovers/${h.id}`}
                            className="font-semibold text-ink hover:text-accent"
                          >
                            {formatDate(h.shiftDate)} — {h.outgoingShift} → {h.incomingShift} shift
                          </Link>
                          {handoverPill(h.status)}
                        </div>
                        <p className="mt-1 text-sm text-ink-2">Boundary {formatDateTime(h.boundaryAt)}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </>
          )}
        </div>

        <div className="min-w-0 space-y-4">
          <Card className="p-4">
            <h2 className="text-h2">About this reference</h2>
            <div className="mt-2 flex items-center gap-2">
              <Avatar name={detail.displayName} size={40} />
              <div>
                <p className="font-semibold">{detail.displayName}</p>
                <p className="text-sm text-ink-2">{typeLabel}</p>
              </div>
            </div>
            <dl className="mt-3 space-y-2 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Age</dt>
                <dd>{detail.ageYears != null ? `${detail.ageYears} years` : "—"}</dd>
              </div>
              {detail.roomLabel ? (
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-2">Room</dt>
                  <dd>{detail.roomLabel}</dd>
                </div>
              ) : null}
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Facility</dt>
                <dd>{detail.facilityName}</dd>
              </div>
              {detail.sourceSystem ? (
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-2">Listed from</dt>
                  <dd>{detail.sourceSystem}</dd>
                </div>
              ) : null}
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Reference added</dt>
                <dd>{formatDate(detail.createdAt)}</dd>
              </div>
            </dl>
            <p className="mt-3 text-sm text-ink-2">
              This is a reference only — name, room and age. Anything clinical lives in the
              clinic or care home&apos;s own system, not in HealthOS.
            </p>
          </Card>
        </div>
      </div>
    </div>
  );
}
