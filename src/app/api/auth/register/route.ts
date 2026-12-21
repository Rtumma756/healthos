// POST /api/auth/register — self-registration. Creates a PENDING
// account only; the account cannot sign in until an Organization
// Admin approves it (see src/lib/services/registration.ts).
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { registerAccount } from "@/lib/services/registration";
import { clientIp, isRateLimited, isSameOriginRequest, readJsonBody } from "@/lib/http-guard";

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "Invalid request." }, { status: 403 });
  }
  if (isRateLimited(`register:${clientIp(req)}`, 10, 60 * 60 * 1000)) {
    return NextResponse.json(
      { error: "Too many account requests. Wait a while and try again." },
      { status: 429 },
    );
  }
  const parsed = await readJsonBody<{
    name?: string;
    email?: string;
    password?: string;
    facilityRequest?: string;
  }>(req, 8 * 1024);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.body;
  let db;
  try {
    db = getDb();
  } catch {
    return NextResponse.json({ error: "No database is connected yet." }, { status: 503 });
  }
  let result;
  try {
    result = await registerAccount(db, {
      name: body.name ?? "",
      email: body.email ?? "",
      password: body.password ?? "",
      facilityRequest: body.facilityRequest ?? "",
    });
  } catch (e) {
    // D2: the database IS configured here (getDb() succeeded) — a
    // query failed. Say so honestly instead of claiming no database
    // is connected; the real error goes to the server log only.
    console.error("POST /api/auth/register failed", e);
    return NextResponse.json({ error: "Something went wrong creating the account. Try again." }, { status: 500 });
  }
  if (!result.ok) {
    if (result.errors) {
      return NextResponse.json({ error: "Check the fields below.", fieldErrors: result.errors }, { status: 400 });
    }
    return NextResponse.json({ error: result.error ?? "Could not create the account. Try again." }, { status: 400 });
  }
  return NextResponse.json({ ok: true }, { status: 201 });
}
