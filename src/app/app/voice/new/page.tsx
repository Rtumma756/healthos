// New simulated call (Phase 5 Track B) — 3-step wizard: Choose →
// Run → Review draft. Server shell: permission gate, facilities
// the user may use, scripted scenarios, and which agent purpose is
// active at each facility (a scenario is only offered where its
// agent exists).
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { EmptyState, PageHeader } from "@/components/ui";
import { scenarioList } from "@/lib/voice/scenarios";
import { transcriptionStatus } from "@/lib/voice/transcription";
import { VoiceWizard } from "./voice-wizard";

export const dynamic = "force-dynamic";

export default async function NewVoiceCallPage() {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "voice", "create")) {
    return <EmptyState title="You cannot start a simulated call" body="Your role does not allow starting voice calls. A Clinician, Care Staff, Facility Manager, or Organization Admin can start one." />;
  }
  const db = getDb();
  const allowed = await facilityIdsFor(db, ctx);
  const [facilities, agents] = await Promise.all([
    db.facility.findMany({ where: { organizationId: ctx.user.organizationId, id: { in: allowed } }, orderBy: { name: "asc" } }),
    db.voiceAgent.findMany({ where: { organizationId: ctx.user.organizationId, facilityId: { in: allowed }, status: "active" }, select: { facilityId: true, purpose: true } }),
  ]);
  const agentsByFacility: Record<string, string[]> = {};
  for (const a of agents) {
    (agentsByFacility[a.facilityId] ??= []).push(a.purpose);
  }
  return (
    <div>
      <PageHeader
        title="New simulated call"
        sub="Simulated — demo data only, no real call is ever placed. The draft is previewed before anything is filed, and a person still has to review it before any task is created."
      />
      {facilities.length === 0 ? (
        <EmptyState title="No facility available" body="You have no facility access for Voice. Ask your Organization Admin to add you to a facility." />
      ) : (
        <VoiceWizard
          facilities={facilities.map((f) => ({ id: f.id, name: f.name, kind: f.kind }))}
          scenarios={scenarioList()}
          agentsByFacility={agentsByFacility}
          transcriptionConfigured={transcriptionStatus().configured}
        />
      )}
    </div>
  );
}
