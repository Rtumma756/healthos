// Clinic Operations — module shell (Phase 1). The shell (navigation,
// module identity) is real; the workflows inside are Phase 3 and are
// labelled as not built yet — never presented as working.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { Card, EmptyState, PageHeader, Stepper } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function ClinicsPage() {
  await requireSession();
  return (
    <div>
      <PageHeader
        title="Clinic Operations"
        sub="Referrals, documents and clinic follow-up — for family medical clinics."
        action={<Link href="/app" className="text-sm font-semibold text-accent">← Dashboard</Link>}
      />
      <Stepper steps={["Referral received", "Reviewed", "Follow-up done"]} current={1} />
      <EmptyState
        title="Clinic workflow — not built yet (Phase 3)"
        body="The referral journey — received → classified → information extracted → human review → referral record created → task assigned → follow-up completed — lands in Phase 3, after the shared operational engine (Phase 2). What works today: sign-in + MFA, roles, facilities, tasks, the audit log, plus the Phase 2 engine — inbox, documents with local AI review, workflows, and notifications."
        action={<Link href="/app/inbox" className="font-semibold text-accent">Use the inbox meanwhile →</Link>}
      />
      <Card className="mt-4 p-4">
        <h2 className="text-h2">What Phase 3 will add</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-2">
          <li>Referral pipeline with per-stage SLA, adapted from the CRM stage machine</li>
          <li>Referral records created from reviewed documents, with follow-up tasks assigned</li>
          <li>Operational reporting that reflects completed work</li>
        </ul>
      </Card>
    </div>
  );
}
