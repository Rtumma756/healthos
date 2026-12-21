// POST /api/auth/mfa/setup-complete — finish MFA enrolment.
// Verifies the TOTP code against the secret, enables MFA, and returns
// 10 single-use backup codes (shown ONCE — the user must save them).
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession, getSessionToken } from "@/lib/session";
import { enrolMfa, getSessionContext } from "@/lib/auth";
import { writeAuditEvent } from "@/lib/audit";
import { isSameOriginRequest, readJsonBody } from "@/lib/http-guard";

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "Invalid request." }, { status: 403 });
  }
  const parsed = await readJsonBody<{ secret?: string; code?: string }>(req, 4 * 1024);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.body;
  const secret = (body.secret ?? "").trim();
  const code = (body.code ?? "").trim();
  if (!secret || !code) return NextResponse.json({ error: "Secret and code are required." }, { status: 400 });
  const ctx = await getCurrentSession();
  if (!ctx) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  if (ctx.user.mfaEnabled) {
    return NextResponse.json({ error: "MFA is already set up for this account." }, { status: 400 });
  }
  let db;
  try {
    db = getDb();
  } catch {
    return NextResponse.json({ error: "No database is connected yet." }, { status: 503 });
  }
  const result = await enrolMfa(db, ctx.user.id, secret, code);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
  // The session becomes fully verified now that MFA is enrolled.
  const token = await getSessionToken();
  if (token) {
    const fresh = await getSessionContext(db, token);
    if (fresh) {
      await db.session.updateMany({ where: { userId: ctx.user.id }, data: { mfaVerifiedAt: new Date() } }).catch(() => undefined);
    }
  }
  await writeAuditEvent(db, {
    organizationId: ctx.user.organizationId,
    actorId: ctx.user.id,
    action: "auth.mfa_enrolled",
    entityType: "User",
    entityId: ctx.user.id,
  }).catch(() => undefined);
  return NextResponse.json(
    { ok: true, backupCodes: result.backupCodes },
    { headers: { "Cache-Control": "no-store" } },
  );
}
