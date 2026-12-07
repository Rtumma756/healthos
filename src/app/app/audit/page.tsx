// Audit log — the record of everything. Viewing the log is itself
// audited (audit-of-audit): opening this page writes an audit.view event.
// Export is a CSV behind the MFA step-up gate (see /api/audit/export).
// The hash chain is verified on every load and the result is shown.
// Single toolbar row (ADO pattern): search + action + entity-type +
// actor filters + date range, count inline + chain status pill.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { verifyAuditChain, writeAuditEvent } from "@/lib/audit";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill } from "@/components/design-system";
import { ListToolbar } from "@/components/list-toolbar";
import { PersonCell } from "@/components/avatar";
import { formatDateTime } from "@/lib/dates";
import { auditActors, auditEntityTypes, queryAuditEvents } from "@/lib/services/audit-history";

export const dynamic = "force-dynamic";

function parseDate(raw: string | undefined): Date | undefined {
  if (!raw) return undefined;
  const d = new Date(`${raw}T00:00:00`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function parseEndDate(raw: string | undefined): Date | undefined {
  if (!raw) return undefined;
  const d = new Date(`${raw}T23:59:59.999`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

export default async function AuditPage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string; action?: string; actor?: string; entity?: string; from?: string; to?: string }>;
}) {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "audit", "read")) {
    return <EmptyState title="You cannot view the audit log" body="Your role does not allow reading the audit log. Ask your Organization Admin if you need access." />;
  }
  const db = getDb();
  const params = (await searchParams) ?? {};
  const q = (params.q ?? "").trim();
  const actionFilter = (params.action ?? "").trim();
  const actorFilter = params.actor ?? "";
  const entityFilter = params.entity ?? "";
  const fromRaw = params.from ?? "";
  const toRaw = params.to ?? "";
  const from = parseDate(fromRaw);
  const to = parseEndDate(toRaw);
  const [events, chain, actors, entityTypes] = await Promise.all([
    queryAuditEvents(db, ctx, {
      action: actionFilter || q || undefined,
      actorId: actorFilter || undefined,
      entityType: entityFilter || undefined,
      from,
      to,
    }),
    verifyAuditChain(db, ctx.user.organizationId),
    auditActors(db, ctx),
    auditEntityTypes(db, ctx),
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
  const filtered = Boolean(q || actionFilter || actorFilter || entityFilter || fromRaw || toRaw);

  return (
    <div>
      <PageHeader
        title="Audit log"
        sub="Every consequential action, with who did it and when. Entries are hash-chained and can never be edited or deleted."
      />
      <ListToolbar
        searchPlaceholder="Search by action, e.g. task.created…"
        searchValue={q}
        filters={[
          {
            name: "entity",
            label: "Record type",
            value: entityFilter,
            options: [
              { value: "", label: "All record types" },
              ...entityTypes.map((t) => ({ value: t, label: t })),
            ],
          },
          {
            name: "actor",
            label: "Actor",
            value: actorFilter,
            options: [
              { value: "", label: "Everyone" },
              ...actors.map((a) => ({ value: a.id, label: a.name })),
            ],
          },
        ]}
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
          <span className="flex flex-wrap items-center gap-2">
            <label className="text-sm text-ink-2">
              From{" "}
              <input type="date" name="from" defaultValue={fromRaw} className="min-h-10 rounded-md border border-border bg-white px-2 py-1 text-sm" />
            </label>
            <label className="text-sm text-ink-2">
              To{" "}
              <input type="date" name="to" defaultValue={toRaw} className="min-h-10 rounded-md border border-border bg-white px-2 py-1 text-sm" />
            </label>
            {chain.ok ? (
              <StatusPill variant="success">Chain verified — {chain.checked} events, no breaks</StatusPill>
            ) : (
              <StatusPill variant="danger" className="ds-pill-wrap">
                BROKEN — {chain.reason}
                <span className="block">Row {chain.brokenAtId}</span>
              </StatusPill>
            )}
          </span>
        }
        clearHref={filtered ? "/app/audit" : undefined}
      />
      {events.length === 0 ? (
        <EmptyState
          title="No audit events here"
          body={
            filtered
              ? "No event matches this search or filter. Clear it to see the latest events."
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
                  <td data-label="When" className="py-2 pr-2">{formatDateTime(e.createdAt)}</td>
                  <td data-label="Who" className="py-2 pr-2">
                    {e.actor ? <PersonCell name={e.actor.name} /> : "System"}
                  </td>
                  <td data-label="Action" className="py-2 pr-2 font-mono text-xs">{e.action}</td>
                  <td data-label="What" className="py-2">{e.entityType}{e.entityId ? ` · ${e.entityId.slice(0, 8)}…` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-sm text-ink-2">Showing the latest {events.length} events. Export downloads up to 5,000 as CSV. Each document, task and workflow page also shows its own history.</p>
        </Card>
      )}
    </div>
  );
}
