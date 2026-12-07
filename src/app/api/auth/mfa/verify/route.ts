// POST /api/auth/mfa/verify — TOTP code or single-use backup code.
// Marks the session MFA-verified on success.
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionToken } from "@/lib/session";
import { verifyMfa } from "@/lib/auth";

export async function POST(req: NextRequest) {
  let body: { code?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const code = (body.code ?? "").trim();
  if (!code) return NextResponse.json({ error: "Enter the code from your authenticator app." }, { status: 400 });
  const token = await getSessionToken();
  if (!token) return NextResponse.json({ error: "Your session expired. Sign in again." }, { status: 401 });
  let db;
  try {
    db = getDb();
  } catch {
    return NextResponse.json({ error: "No database is connected yet." }, { status: 503 });
  }
  const result = await verifyMfa(db, token, code);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 401 });
  return NextResponse.json({ ok: true });
}
