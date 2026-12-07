// POST /api/auth/signout — destroy the server session, clear the cookie.
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { clearSessionCookie, destroySession } from "@/lib/auth";
import { getSessionToken } from "@/lib/session";

export async function POST() {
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
