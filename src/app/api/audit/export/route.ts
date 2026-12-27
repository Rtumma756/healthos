// GET /api/audit/export — audit log as CSV.
// MFA step-up gate (OneDocket 4a BUG 7 lesson): a password-only session
// gets NOTHING here — 403 while MFA-pending, 403 for an org user who has
// not enrolled MFA, 403 without audit.export permission. Only a fully
// MFA-verified session with the permission reaches the export. The
// export itself is audited (audit-of-audit: who viewed the log).
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { hasPermission } from "@/lib/permissions";
import { auditEventsToCsv, writeAuditEvent } from "@/lib/audit";

export async function GET() {
  const ctx = await getCurrentSession();
  if (!ctx) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  if (ctx.mfaPending) {
    return NextResponse.json({ error: "Finish the two-factor check first." }, { status: 403 });
  }
  if (!ctx.user.mfaEnabled) {
    return NextResponse.json({ error: "Set up MFA first." }, { status: 403 });
  }
  if (!hasPermission(ctx.user.roles, "audit", "export")) {
    return NextResponse.json({ error: "Your role does not allow exporting the audit log." }, { status: 403 });
  }
  let db;
  try {
    db = getDb();
  } catch {
    return NextResponse.json({ error: "No database is connected yet." }, { status: 503 });
  }
  const rows = await db.auditEvent.findMany({
    where: { organizationId: ctx.user.organizationId },
    orderBy: { createdAt: "asc" },
    take: 5000,
  });
  const csv = auditEventsToCsv(
    rows.map((r) => ({
      at: r.createdAt,
      actorId: r.actorId,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      before: r.before,
      after: r.after,
    })),
  );
  await writeAuditEvent(db, {
    organizationId: ctx.user.organizationId,
    actorId: ctx.user.id,
    action: "audit.export",
    entityType: "AuditEvent",
    after: { rows: rows.length },
  }).catch(() => undefined);
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="healthos-audit-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
}
