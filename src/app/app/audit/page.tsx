// Audit log — the record of everything. Viewing the log is itself
// audited (audit-of-audit): opening this page writes an audit.view event.
// Export is a CSV behind the MFA step-up gate (see /api/audit/export).
// The hash chain is verified on every load and the result is shown.
// Single toolbar row (ADO pattern): search + Export action + count
// inline + chain status pill — no separate status line.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { verifyAuditChain, writeAuditEvent } from "@/lib/audit";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill } from "@/components/design-system";
import { ListToolbar } from "@/components/list-toolbar";
import { PersonCell } from "@/components/avatar";

export const dynamic = "force-dynamic";

export default async function AuditPage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string }>;
}) {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "audit", "read")) {
    return <EmptyState title="You cannot view the audit log" body="Your role does not allow reading the audit log. Ask your Organization Admin if you need access." />;
  }
  const db = getDb();
  const params = (await searchParams) ?? {};
  const q = (params.q ?? "").trim();
  const [events, chain] = await Promise.all([
    db.auditEvent.findMany({
      where: {
        organizationId: ctx.user.organizationId,
        ...(q ? { action: { contains: q, mode: "insensitive" } } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { actor: true },
    }),
    verifyAuditChain(db, ctx.user.organizationId),
  ]);
  // Audit-of-audit: viewing the log is recorded (after the read, so this
  // view itself appears on the next load, not this one).
  await writeAuditEvent(db, {
    organizationId: ctx.user.organizationId,
    actorId: ctx.user.id,
    action: "audit.view",
    entityType: "AuditEvent",
    after: { rowsShown: events.length },
  }).catch(() => undefined);

  const canExport = hasPermission(ctx.user.roles, "audit", "export");

  return (
    <div>
      <PageHeader
        title="Audit log"
        sub="Every consequential action, with who did it and when. Entries are hash-chained and can never be edited or deleted."
      />
      <ListToolbar
        searchPlaceholder="Search by action, e.g. task.created…"
        searchValue={q}
        count={`Showing the latest ${events.length} events`}
        action={
          canExport ? (
            <Link
              href="/api/audit/export"
              className="inline-flex min-h-10 items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark"
            >
              Export CSV
            </Link>
          ) : undefined
        }
        extra={
          chain.ok ? (
            <StatusPill variant="success">Chain verified — {chain.checked} events, no breaks</StatusPill>
          ) : (
            <StatusPill variant="danger" className="ds-pill-wrap">
              BROKEN — {chain.reason}
              <span className="block">Row {chain.brokenAtId}</span>
            </StatusPill>
          )
        }
        clearHref={q ? "/app/audit" : undefined}
      />
      {events.length === 0 ? (
        <EmptyState
          title="No audit events yet"
          body={
            q
              ? "No event matches this search. Clear it to see the latest events."
              : "Actions you take — sign-ins, task changes, facility changes — will appear here."
          }
        />
      ) : (
        <Card className="p-4">
          <table className="hos-responsive w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-ink-3">
                <th className="py-2 pr-2 font-semibold">When</th>
                <th className="py-2 pr-2 font-semibold">Who</th>
                <th className="py-2 pr-2 font-semibold">Action</th>
                <th className="py-2 font-semibold">What</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id} className="border-b border-border last:border-0">
                  <td data-label="When" className="py-2 pr-2">{new Date(e.createdAt).toLocaleString("en-CA")}</td>
                  <td data-label="Who" className="py-2 pr-2">
                    {e.actor ? <PersonCell name={e.actor.name} /> : "System"}
                  </td>
                  <td data-label="Action" className="py-2 pr-2 font-mono text-xs">{e.action}</td>
                  <td data-label="What" className="py-2">{e.entityType}{e.entityId ? ` · ${e.entityId.slice(0, 8)}…` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-sm text-ink-2">Showing the latest {events.length} events. Export downloads up to 5,000 as CSV.</p>
        </Card>
      )}
    </div>
  );
}
