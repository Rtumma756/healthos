// Record an observation — Phase 4, design pack screen 04 with real
// data. A 3-step wizard (Observe → Confirm → Follow up): nothing
// saves until the recorder passes the confirm step and the form is
// submitted. Voice dictation is capture-only — the transcribed text
// is shown in the confirm step for the recorder to check.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { EmptyState, PageHeader, Stepper } from "@/components/ui";
import { listResidents } from "@/lib/services/observations";
import { listAssigneesForFacility } from "@/lib/services/assignees";
import { ObservationWizard } from "./observation-wizard";

export const dynamic = "force-dynamic";

export default async function NewObservationPage() {
  const ctx = await requireSession();
  const db = getDb();
  if (!hasPermission(ctx.user.roles, "observations", "create")) {
    return (
      <EmptyState
        title="You cannot record observations"
        body="Only Care Staff, a Clinician, a Facility Manager or an Organization Admin can record an observation. Ask your Organization Admin if you need access."
      />
    );
  }
  const residents = await listResidents(db, ctx);
  const ltcFacilities = await db.facility.findMany({
    where: { organizationId: ctx.user.organizationId, kind: "ltc" },
    select: { id: true, name: true },
  });
  const assigneesByFacility: Record<string, { id: string; name: string }[]> = {};
  for (const f of ltcFacilities) {
    assigneesByFacility[f.id] = await listAssigneesForFacility(db, ctx.user.organizationId, f.id);
  }
  return (
    <div>
      <PageHeader
        title="Record an observation"
        sub="What a caregiver noticed about a resident — plain words, checked by you before it saves."
        action={<Link href="/app/ltc" className="text-sm font-semibold text-accent">← All observations</Link>}
      />
      <Stepper steps={["Observe", "Confirm", "Follow up"]} current={1} />
      {residents.length === 0 ? (
        <EmptyState
          title="No residents yet"
          body="There are no residents at the homes you can see. Ask your Organization Admin to add the residents for this home first."
        />
      ) : (
        <ObservationWizard
          residents={residents.map((r) => ({
            id: r.id,
            displayName: r.displayName,
            roomLabel: r.roomLabel,
            facilityId: r.facilityId,
            facilityName: r.facility?.name ?? "—",
          }))}
          assigneesByFacility={assigneesByFacility}
        />
      )}
      <p className="mt-4 text-xs text-ink-2">
        Flag note: the flag list is a proposal for the synthetic demo — a clinically reviewed list is still owed before any real use. Flags route an observation to a person; they never diagnose, prescribe, or trigger a clinical action.
      </p>
    </div>
  );
}
