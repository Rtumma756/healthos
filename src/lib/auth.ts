// HealthOS auth — real credentials auth, not a demo persona switcher.
// Proven bar: OneDocket Phase 4a (bcrypt + server sessions + TOTP MFA).
//   - Passwords hashed with bcrypt (never stored, never logged).
//   - Server sessions in the database (Session rows, sha256-hashed token
//     in the cookie, 12-hour expiry, MFA step-up).
//   - TOTP MFA (otplib): enrolment (secret encrypted at rest with
//     AES-256-GCM), verification, and hashed one-time backup codes.
//   - MFA is REQUIRED for organisation users: a user who has not enrolled
//     is sent to /auth/mfa/setup after sign-in and cannot reach the app
//     until enrolment completes.
//   - Supabase Auth path: src/lib/supabase-auth.ts implements the same
//     operations against Supabase Auth + native TOTP MFA
//     (supabase.auth.mfa). It becomes live only when AUTH_PROVIDER=supabase
//     and a hosted Supabase project exists (HOSTED-DB-WIRING.md); the
//     local server auth below is the Phase 1 live path.
import bcrypt from "bcryptjs";
import { authenticator } from "otplib";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { PrismaClient, User } from "@prisma/client";
import { getDb, withTransactionRetry } from "./db";

// DEFECT (Dec 9 fix): otplib v12 defaults the TOTP verification window
// to 0 — only the exact current 30-second step is accepted — and
// `authenticator.verify({ token, secret, window })` IGNORES a per-call
// window (verify() only reads token/secret; the window comes from the
// instance options). Any clock offset between the user's authenticator
// app and the server that crosses a step boundary therefore rejects a
// genuine code. Allow ±1 step (RFC 6238 recommended tolerance): a code
// from the previous, current, or next 30-second step verifies. This is
// the single verify funnel for both paths — enrolment confirm
// (enrolMfa) and sign-in verify (verifyMfa) both go through verifyTotp
// below — so one setting fixes both. It does not weaken MFA materially:
// the code is still single-step, 6 digits, and time-bound, and far-off
// or wrong codes are still rejected.
authenticator.options = { ...authenticator.options, window: 1 };

export const SESSION_COOKIE = "healthos-session";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const BCRYPT_ROUNDS = 12;
// Tests hash a password per user created (helpers makeUser) and bcryptjs
// is very slow on this VM (~13 s per hash at cost 12, ~8–17 s per
// compare), which timed out the shipped suite at the default 30 s limit
// (QA D3). Cost 4 in the TEST environment only keeps the suite fast; the
// production path stays at cost 12 (the OneDocket security bar) — never
// lower it there. Every bcrypt hash in this file must go through
// bcryptRounds() — enrolMfa hashes 10 backup codes, which at cost 12
// alone exceeds a test timeout.
const TEST_BCRYPT_ROUNDS = 4;

function bcryptRounds(): number {
  return process.env.NODE_ENV === "test" ? TEST_BCRYPT_ROUNDS : BCRYPT_ROUNDS;
}

export function hashPassword(plain: string): string {
  return bcrypt.hashSync(plain, bcryptRounds());
}

// Password rule for self-registration (Dec 10): there was no prior
// rule in this file — only bcrypt hashing — so this is the rule now:
// at least 12 characters. Plain-words error, never a stack trace.
export const MIN_PASSWORD_LENGTH = 12;

export function validatePassword(plain: string): string | null {
  if (!plain || plain.trim().length === 0) return "Enter a password.";
  if (plain.length < MIN_PASSWORD_LENGTH) {
    return `Your password needs at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  return null;
}

export function verifyPassword(plain: string, hash: string): boolean {
  return bcrypt.compareSync(plain, hash);
}

// ---------- TOTP secret encryption at rest ----------
// AES-256-GCM; the key comes from MFA_ENCRYPTION_KEY (a passphrase —
// hashed to 32 bytes). Without the env var the app uses a dev-only key
// and logs a warning; production without the key refuses to enrol MFA.
function mfaKey(): Buffer {
  const pass = process.env.MFA_ENCRYPTION_KEY;
  if (!pass) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("MFA_ENCRYPTION_KEY is required in production.");
    }
    console.warn("[auth] MFA_ENCRYPTION_KEY not set — using a dev-only key. Do not use in production.");
    return createHash("sha256").update("healthos-dev-only-mfa-key").digest();
  }
  return createHash("sha256").update(pass).digest();
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", mfaKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

export function decryptSecret(stored: string): string {
  const buf = Buffer.from(stored, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", mfaKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

// ---------- Sessions ----------

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface SessionContext {
  user: User & { roles: string[] };
  mfaPending: boolean;
}

export async function createSession(
  db: PrismaClient,
  userId: string,
  opts: { userAgent?: string; ipAddress?: string } = {},
): Promise<{ token: string; sessionId: string }> {
  const token = randomBytes(32).toString("hex");
  const session = await db.session.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      userAgent: opts.userAgent ?? null,
      ipAddress: opts.ipAddress ?? null,
    },
  });
  return { token, sessionId: session.id };
}

export async function getSessionContext(db: PrismaClient, token: string): Promise<SessionContext | null> {
  const session = await db.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { include: { userRoles: { include: { role: true } } } } },
  });
  if (!session) return null;
  if (session.expiresAt.getTime() < Date.now()) {
    await db.session.delete({ where: { id: session.id } }).catch(() => undefined);
    return null;
  }
  await db.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date() } }).catch(() => undefined);
  const { userRoles, ...user } = session.user as typeof session.user & {
    userRoles: { role: { name: string } }[];
  };
  return {
    user: { ...user, roles: userRoles.map((ur) => ur.role.name) },
    mfaPending: session.mfaVerifiedAt == null,
  };
}

export async function destroySession(db: PrismaClient, token: string): Promise<void> {
  await db.session.delete({ where: { tokenHash: hashToken(token) } }).catch(() => undefined);
}

// ---------- Sign-in ----------

export type SignInResult =
  | { ok: false; error: string }
  | { ok: true; needsMfa: true; token: string }
  | { ok: true; needsMfa: false; token: string };

// Plain-words rejection for an account still waiting for approval.
// Every other failure (unknown email, wrong password, suspended,
// rejected) stays the generic message so sign-in never reveals
// whether an email has an account or what happened to it.
export const PENDING_SIGNIN_MESSAGE =
  "Your account is waiting for approval. An Organization Admin will review it, then you can sign in.";

export async function signIn(
  db: PrismaClient,
  email: string,
  password: string,
  opts: { userAgent?: string; ipAddress?: string } = {},
): Promise<SignInResult> {
  const user = await db.user.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!user) return { ok: false, error: "Invalid email or password." };
  if (user.status === "pending") return { ok: false, error: PENDING_SIGNIN_MESSAGE };
  if (user.status !== "active") return { ok: false, error: "Invalid email or password." };
  if (!verifyPassword(password, user.passwordHash)) return { ok: false, error: "Invalid email or password." };
  const { token } = await createSession(db, user.id, opts);
  if (user.mfaEnabled) {
    // Session exists but is NOT fully authenticated until MFA passes.
    return { ok: true, needsMfa: true, token };
  }
  // No MFA enrolled yet: the session is verified immediately, but an org
  // user is forced to enrol MFA before reaching the app (see
  // requireOrgMfa in the app shell).
  await db.session.updateMany({ where: { tokenHash: hashToken(token) }, data: { mfaVerifiedAt: new Date() } });
  return { ok: true, needsMfa: false, token };
}

// ---------- MFA enrolment & verification ----------

export function generateMfaSecret(email: string): { secret: string; otpauthUrl: string } {
  const secret = authenticator.generateSecret();
  const otpauthUrl = authenticator.keyuri(email, "HealthOS", secret);
  return { secret, otpauthUrl };
}

export function verifyTotp(secret: string, code: string): boolean {
  return authenticator.verify({ token: code.replace(/\s+/g, ""), secret });
}

export async function enrolMfa(
  db: PrismaClient,
  userId: string,
  secret: string,
  code: string,
): Promise<{ ok: boolean; backupCodes?: string[]; error?: string }> {
  if (!verifyTotp(secret, code)) return { ok: false, error: "That code did not match. Check your authenticator app and try again." };
  const backupCodes = Array.from({ length: 10 }, () => {
    const n = randomBytes(5).toString("hex").toUpperCase();
    return `${n.slice(0, 5)}-${n.slice(5)}`;
  });
  // Interactive form via withTransactionRetry (P1, Dec 11, 2026):
  // same writes, healed once if the pooled connection is stale.
  // encryptSecret/bcrypt are pure computation — safe to re-run; the
  // backup codes themselves are generated before the transaction.
  await withTransactionRetry(db, async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { mfaEnabled: true, mfaSecret: encryptSecret(secret) } });
    await tx.mfaBackupCode.deleteMany({ where: { userId } });
    for (const code of backupCodes) {
      await tx.mfaBackupCode.create({ data: { userId, codeHash: bcrypt.hashSync(code, bcryptRounds()) } });
    }
  });
  return { ok: true, backupCodes };
}

export async function verifyMfa(
  db: PrismaClient,
  token: string,
  code: string,
): Promise<{ ok: boolean; error?: string }> {
  const ctx = await getSessionContext(db, token);
  if (!ctx) return { ok: false, error: "Your session expired. Sign in again." };
  const user = ctx.user;
  // Backup codes are single-use: try TOTP first, then backup codes.
  if (user.mfaSecret) {
    try {
      if (verifyTotp(decryptSecret(user.mfaSecret), code)) {
        await db.session.updateMany({ where: { tokenHash: hashToken(token) }, data: { mfaVerifiedAt: new Date() } });
        return { ok: true };
      }
    } catch {
      // Decryption failure (e.g. key rotated) — fall through to backup codes.
    }
  }
  const codes = await db.mfaBackupCode.findMany({ where: { userId: user.id, usedAt: null } });
  for (const row of codes) {
    if (bcrypt.compareSync(code, row.codeHash)) {
      await withTransactionRetry(db, async (tx) => {
        await tx.mfaBackupCode.update({ where: { id: row.id }, data: { usedAt: new Date() } });
        await tx.session.updateMany({ where: { tokenHash: hashToken(token) }, data: { mfaVerifiedAt: new Date() } });
      });
      return { ok: true };
    }
  }
  return { ok: false, error: "That code did not match. Try again, or use a backup code." };
}

// Every organisation user must enrol MFA (no external/portal user type
// exists in Phase 1 — all users are org users).
export function isOrgUser(roles: string[]): boolean {
  return roles.length > 0;
}

export function sessionCookie(token: string): string {
  const expires = new Date(Date.now() + SESSION_TTL_MS);
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires.toUTCString()}${
    process.env.NODE_ENV === "production" ? "; Secure" : ""
  }`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Expires=Thu, 01 Jan 1970 00:00:00 GMT${
    process.env.NODE_ENV === "production" ? "; Secure" : ""
  }`;
}

export { getDb };
