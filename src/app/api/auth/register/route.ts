// POST /api/auth/register — self-registration. Creates a PENDING
// account only; the account cannot sign in until an Organization
// Admin approves it (see src/lib/services/registration.ts).
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { registerAccount } from "@/lib/services/registration";

export async function POST(req: NextRequest) {
  let body: { name?: string; email?: string; password?: string; facilityRequest?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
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
  } catch {
    return NextResponse.json({ error: "No database is connected yet." }, { status: 503 });
  }
  if (!result.ok) {
    if (result.errors) {
      return NextResponse.json({ error: "Check the fields below.", fieldErrors: result.errors }, { status: 400 });
    }
    return NextResponse.json({ error: result.error ?? "Could not create the account. Try again." }, { status: 400 });
  }
  return NextResponse.json({ ok: true }, { status: 201 });
}
