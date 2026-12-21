// POST /api/auth/signin — email + password. Sets the session cookie.
// Returns { needsMfa } so the client routes to /auth/mfa when MFA is
// enrolled, or to /app (which forces enrolment) when it is not.
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { sessionCookie, signIn, PENDING_SIGNIN_MESSAGE } from "@/lib/auth";
import { writeAuditEvent } from "@/lib/audit";
import { clientIp, isRateLimited, isSameOriginRequest, readJsonBody } from "@/lib/http-guard";

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "Invalid request." }, { status: 403 });
  }
  const parsed = await readJsonBody<{ email?: string; password?: string }>(req, 8 * 1024);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.body;
  const email = (body.email ?? "").trim();
  const password = body.password ?? "";
  if (!email || !password) {
    return NextResponse.json({ error: "Email and password are required." }, { status: 400 });
  }
  // Best-effort per-instance throttle (see http-guard.ts honest limit).
  if (isRateLimited(`signin:${clientIp(req)}:${email.toLowerCase()}`, 15, 10 * 60 * 1000)) {
    return NextResponse.json(
      { error: "Too many sign-in attempts. Wait a few minutes and try again." },
      { status: 429 },
    );
  }
  let db;
  try {
    db = getDb();
  } catch {
    return NextResponse.json({ error: "No database is connected yet." }, { status: 503 });
  }
  let result;
  try {
    result = await signIn(db, email, password, {
      userAgent: req.headers.get("user-agent") ?? undefined,
      ipAddress: req.headers.get("x-forwarded-for") ?? undefined,
    });
  } catch (e) {
    // D2: the database IS configured here (getDb() succeeded) — a
    // query failed. Say so honestly instead of claiming no database
    // is connected; the real error goes to the server log only.
    console.error("POST /api/auth/signin failed", e);
    return NextResponse.json({ error: "Something went wrong signing in. Try again." }, { status: 500 });
  }
  if (!result.ok) {
    // A pending account is turned away in plain words — and the
    // attempt is audited, so an admin can see someone is waiting.
    if (result.error === PENDING_SIGNIN_MESSAGE) {
      try {
        const pendingUser = await db.user.findUnique({ where: { email: email.toLowerCase() } });
        if (pendingUser) {
          await writeAuditEvent(db, {
            organizationId: pendingUser.organizationId,
            actorId: pendingUser.id,
            action: "auth.signin-denied",
            entityType: "User",
            entityId: pendingUser.id,
            after: { email: pendingUser.email, reason: "pending-approval" },
          }).catch(() => undefined);
        }
      } catch {
        // Audit failure never blocks the sign-in answer.
      }
    }
    return NextResponse.json({ error: result.error }, { status: 401 });
  }
  let user = null;
  try {
    user = await db.user.findUnique({ where: { email: email.toLowerCase() } });
  } catch (e) {
    // D2: same as above — configured DB, failed query, not "no database".
    console.error("POST /api/auth/signin user lookup failed", e);
    return NextResponse.json({ error: "Something went wrong signing in. Try again." }, { status: 500 });
  }
  if (user) {
    await writeAuditEvent(db, {
      organizationId: user.organizationId,
      actorId: user.id,
      action: "auth.signin",
      entityType: "User",
      entityId: user.id,
      after: { email: user.email, needsMfa: result.needsMfa },
    }).catch(() => undefined);
  }
  const res = NextResponse.json({ ok: true, needsMfa: result.needsMfa });
  res.headers.set("Set-Cookie", sessionCookie(result.token));
  return res;
}
