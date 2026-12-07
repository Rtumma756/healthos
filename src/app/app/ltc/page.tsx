// LTC Operations — module shell (Phase 1). The shell (navigation,
// module identity) is real; the workflows inside are Phase 4 and are
// labelled as not built yet — never presented as working.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { Card, EmptyState, PageHeader, Stepper } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function LtcPage() {
  await requireSession();
  return (
    <div>
      <PageHeader
        title="LTC Operations"
        sub="Observations, handovers and care tasks — for long-term care homes."
        action={<Link href="/app" className="text-sm font-semibold text-accent">← Dashboard</Link>}
      />
      <Stepper steps={["Observe", "Confirm", "Follow up"]} current={1} />
      <EmptyState
        title="LTC workflow — not built yet (Phase 4)"
        body="The observation journey — recorded → structured information → human review → follow-up task → caregiver assigned → acknowledgement → completion — lands in Phase 4, after the shared operational engine (Phase 2). What works today: sign-in + MFA, roles, facilities, tasks, and the audit log."
        action={<Link href="/app/tasks" className="font-semibold text-accent">Use tasks meanwhile →</Link>}
      />
      <Card className="mt-4 p-4">
        <h2 className="text-h2">What Phase 4 will add</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-2">
          <li>Observation recording with the plain-language flag taxonomy, clinically reviewed before use</li>
          <li>Shift handover: compile → review → acknowledge, with acknowledgement locked to the signed-in user</li>
          <li>Supervisor view that reconciles completed work</li>
        </ul>
      </Card>
    </div>
  );
}
