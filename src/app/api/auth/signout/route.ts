// POST /api/auth/signout — destroy the server session, clear the cookie.
import { NextRequest, NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/http-guard";
import { getDb } from "@/lib/db";
import { clearSessionCookie, destroySession } from "@/lib/auth";
import { getSessionToken } from "@/lib/session";

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "Invalid request." }, { status: 403 });
  }
  const token = await getSessionToken();
  if (token) {
    try {
      await destroySession(getDb(), token);
    } catch {
      // No database — nothing to destroy server-side.
    }
  }
  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", clearSessionCookie());
  return res;
}
