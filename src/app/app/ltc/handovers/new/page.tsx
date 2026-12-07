// Compile a handover — Phase 4. Manager/Admin only: pick the home,
// the date the outgoing shift worked, and the outgoing shift. The
// compile snapshots the 5 fixed items from live data.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ActionForm } from "@/components/action-form";
import { compileHandoverAction } from "@/lib/actions";

export const dynamic = "force-dynamic";

export default async function NewHandoverPage() {
  const ctx = await requireSession();
  const db = getDb();
  if (!hasPermission(ctx.user.roles, "handovers", "create")) {
    return (
      <EmptyState
        title="You cannot compile handovers"
        body="Only a Facility Manager or Organization Admin can compile a handover. Ask your Organization Admin if you need access."
      />
    );
  }
  const allowed = await facilityIdsFor(db, ctx);
  const facilities = await db.facility.findMany({
    where: { organizationId: ctx.user.organizationId, id: { in: allowed }, kind: "ltc" },
    orderBy: { name: "asc" },
  });
  const todayToronto = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
  return (
    <div>
      <PageHeader
        title="Compile a handover"
        sub="Snapshot the shift's observations, escalations and carried-over tasks into the 5 items the incoming shift acknowledges."
        action={<Link href="/app/ltc/handovers" className="text-sm font-semibold text-accent">← All handovers</Link>}
      />
      <Card className="p-4">
        <ActionForm action={compileHandoverAction} submitLabel="Compile handover" pendingLabel="Compiling…">
          <label htmlFor="hov-facility" className="mb-1 block text-xs font-semibold text-ink-2">Home</label>
          <select id="hov-facility" name="facilityId" defaultValue={facilities[0]?.id ?? ""} className="mb-2 w-full rounded-md border border-border bg-white px-3 py-2 text-sm">
            {facilities.map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
          <label htmlFor="hov-date" className="mb-1 block text-xs font-semibold text-ink-2">Date the outgoing shift worked</label>
          <input id="hov-date" name="shiftDate" type="date" defaultValue={todayToronto} className="mb-2 w-full rounded-md border border-border bg-white px-3 py-2 text-sm" />
          <label htmlFor="hov-shift" className="mb-1 block text-xs font-semibold text-ink-2">Outgoing shift</label>
          <select id="hov-shift" name="outgoingShift" defaultValue="day" className="mb-2 w-full rounded-md border border-border bg-white px-3 py-2 text-sm">
            <option value="day">Day (7:00 a.m. – 7:00 p.m.) → Night</option>
            <option value="night">Night (7:00 p.m. – 7:00 a.m.) → Day</option>
          </select>
          <label htmlFor="hov-note" className="mb-1 block text-xs font-semibold text-ink-2">Note for the incoming shift (optional)</label>
          <input id="hov-note" name="supervisorNote" placeholder="e.g. watch Room 214 overnight" className="mb-2 w-full rounded-md border border-border bg-white px-3 py-2 text-sm" />
          <p className="mb-2 text-xs text-ink-2">
            Compiling again before signing replaces the items with fresh live data (audited). A signed handover cannot be re-compiled — a correction is recorded as a new observation instead.
          </p>
        </ActionForm>
      </Card>
    </div>
  );
}
