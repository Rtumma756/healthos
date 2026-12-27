// GET /api/auth/mfa/setup-begin — start MFA enrolment.
// Returns the TOTP secret + otpauth URL + QR code image for the user's
// authenticator app. Requires a signed-in session; refused if MFA is
// already enrolled. The secret is returned for hand entry (standard
// enrolment UX) and sent back with the verification code to complete.
import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { getCurrentSession } from "@/lib/session";
import { generateMfaSecret } from "@/lib/auth";
import { isRateLimited } from "@/lib/http-guard";

export async function GET() {
  const ctx = await getCurrentSession();
  if (!ctx) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  // Each call mints a fresh secret; bound enrolment attempts per user.
  if (isRateLimited(`mfa-setup-begin:${ctx.user.id}`, 10, 10 * 60_000)) {
    return NextResponse.json(
      { error: "Too many MFA setup attempts — wait a few minutes and try again." },
      { status: 429, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (ctx.user.mfaEnabled) {
    return NextResponse.json({ error: "MFA is already set up for this account." }, { status: 400 });
  }
  const { secret, otpauthUrl } = generateMfaSecret(ctx.user.email);
  const qrCode = await QRCode.toDataURL(otpauthUrl);
  return NextResponse.json(
    { secret, otpauthUrl, qrCode },
    { headers: { "Cache-Control": "no-store" } },
  );
}
