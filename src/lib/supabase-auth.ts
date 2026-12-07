// HealthOS Supabase Auth adapter — Supabase Auth (email/password) +
// native TOTP MFA (supabase.auth.mfa).
//
// Status: WRITTEN AND UNIT-TESTED against a stub client, NOT yet verified
// against a live Supabase project — there is no Supabase CLI or token in
// this environment and the hosted project does not exist yet (see
// HOSTED-DB-WIRING.md). The adapter becomes the live path only when
// AUTH_PROVIDER=supabase AND NEXT_PUBLIC_SUPABASE_URL /
// NEXT_PUBLIC_SUPABASE_ANON_KEY are set. Until then the app runs the
// local server auth in src/lib/auth.ts (the OneDocket bar) and this
// module throws a clear "not configured" error instead of silently
// falling back — fail closed, never half-authenticated.
//
// Supabase MFA facts this adapter relies on (verify against the live
// dashboard at wiring time):
//   * supabase.auth.mfa.enroll({ factorType: "totp" }) returns a TOTP
//     secret + otpauth URI (shown as a QR code at enrolment).
//   * supabase.auth.mfa.challenge({ factorId }) then
//     supabase.auth.mfa.verify({ factorId, challengeId, code }) completes
//     the step-up; the session's AAL rises to aal2.
//   * supabase.auth.mfa.listFactors() lists enrolled factors.
//   * Supabase MFA has NO native backup codes. In Supabase mode, MFA
//     recovery is an admin action (unenrol the factor so the user can
//     re-enrol); the local path's single-use backup codes do not carry
//     over. That gap is recorded in PHIPA-GATES.md — do not claim backup
//     codes exist in Supabase mode.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export class SupabaseNotConfiguredError extends Error {
  constructor() {
    super(
      "Supabase Auth is not configured — set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (see HOSTED-DB-WIRING.md).",
    );
    this.name = "SupabaseNotConfiguredError";
  }
}

export function isSupabaseConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured()) throw new SupabaseNotConfiguredError();
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL as string,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
  );
}

/** Which auth provider the app runs. "local" is the Phase 1 live path. */
export function authProvider(): "local" | "supabase" {
  return process.env.AUTH_PROVIDER === "supabase" ? "supabase" : "local";
}

export interface SupabaseAuthResult {
  ok: boolean;
  error?: string;
  /** True when the session is aal1 and an MFA challenge is still required. */
  needsMfa?: boolean;
  userId?: string;
  email?: string;
}

export interface MfaEnrolment {
  factorId: string;
  secret: string;
  otpauthUrl: string;
  qrCode: string;
}

/** Email/password sign-up (email confirmation ON in the Supabase dashboard). */
export async function supabaseSignUp(
  client: SupabaseClient,
  email: string,
  password: string,
  displayName: string,
): Promise<SupabaseAuthResult> {
  const { data, error } = await client.auth.signUp({
    email: email.trim().toLowerCase(),
    password,
    options: { data: { display_name: displayName } },
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, userId: data.user?.id, email: data.user?.email };
}

/** Email/password sign-in. Returns needsMfa when AAL is aal1 and factors exist. */
export async function supabaseSignIn(
  client: SupabaseClient,
  email: string,
  password: string,
): Promise<SupabaseAuthResult> {
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) return { ok: false, error: error.message };
  const { data: aal } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
  const needsMfa = aal?.currentLevel === "aal1" && (aal?.nextLevel === "aal2" || (aal?.currentLevel as string) === "aal1");
  return { ok: true, needsMfa: Boolean(needsMfa), userId: data.user?.id, email: data.user?.email };
}

/** Enrol a TOTP factor. The caller shows secret/qrCode, then verifies with supabaseVerifyMfaEnrolment. */
export async function supabaseEnrolTotp(
  client: SupabaseClient,
  displayName = "HealthOS Authenticator",
): Promise<{ ok: boolean; error?: string; enrolment?: MfaEnrolment }> {
  const { data, error } = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: displayName });
  if (error || !data) return { ok: false, error: error?.message ?? "MFA enrolment failed." };
  return {
    ok: true,
    enrolment: {
      factorId: data.id,
      secret: data.totp.secret,
      otpauthUrl: data.totp.uri,
      qrCode: data.totp.qr_code,
    },
  };
}

/** Verify the enrolment code (completes enrolment of the factor). */
export async function supabaseVerifyMfaEnrolment(
  client: SupabaseClient,
  factorId: string,
  code: string,
): Promise<SupabaseAuthResult> {
  const { data: challenge, error: challengeError } = await client.auth.mfa.challenge({ factorId });
  if (challengeError || !challenge) return { ok: false, error: challengeError?.message ?? "MFA challenge failed." };
  const { error } = await client.auth.mfa.verify({
    factorId,
    challengeId: challenge.id,
    code: code.replace(/\s+/g, ""),
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/** Step-up: challenge + verify a TOTP code for an already-enrolled factor. */
export async function supabaseVerifyMfa(
  client: SupabaseClient,
  factorId: string,
  code: string,
): Promise<SupabaseAuthResult> {
  return supabaseVerifyMfaEnrolment(client, factorId, code);
}

/** List enrolled MFA factors for the current user. */
export async function supabaseListFactors(
  client: SupabaseClient,
): Promise<{ ok: boolean; error?: string; factors?: { id: string; friendlyName?: string; status: string }[] }> {
  const { data, error } = await client.auth.mfa.listFactors();
  if (error) return { ok: false, error: error.message };
  return {
    ok: true,
    factors: (data?.totp ?? []).map((f) => ({ id: f.id, friendlyName: f.friendly_name, status: f.status })),
  };
}

export async function supabaseSignOut(client: SupabaseClient): Promise<void> {
  await client.auth.signOut();
}
