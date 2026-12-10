import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authenticator } from "otplib";
import { createHmac } from "node:crypto";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import { signIn, enrolMfa, verifyMfa, verifyTotp, createSession, getSessionContext, hashPassword, verifyPassword } from "../src/lib/auth";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let email: string;

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const user = await makeUser(db, orgId, { email: `${uniq("auth")}@test.demo`, name: "Auth Test" });
  email = user.email;
});

afterAll(async () => {
  await db.$disconnect();
});

describe("passwords", () => {
  it("hashes verify, wrong passwords do not", () => {
    const hash = hashPassword("correct-horse-battery");
    expect(verifyPassword("correct-horse-battery", hash)).toBe(true);
    expect(verifyPassword("wrong", hash)).toBe(false);
  });
});

describe("sign-in", () => {
  it("signs in with the right password, needsMfa=false before enrolment", async () => {
    const res = await signIn(db, email, "test-password-2026");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.needsMfa).toBe(false);
  });

  it("rejects the wrong password and unknown users with the same message", async () => {
    const wrong = await signIn(db, email, "nope");
    expect(wrong.ok).toBe(false);
    const unknown = await signIn(db, `${uniq("nobody")}@test.demo`, "test-password-2026");
    expect(unknown.ok).toBe(false);
    if (!wrong.ok && !unknown.ok) expect(wrong.error).toBe(unknown.error);
  });

  it("rejects a suspended user", async () => {
    const suspended = await makeUser(db, orgId, { email: `${uniq("susp")}@test.demo` });
    await db.user.update({ where: { id: suspended.id }, data: { status: "suspended" } });
    const res = await signIn(db, suspended.email, "test-password-2026");
    expect(res.ok).toBe(false);
  });
});

describe("TOTP MFA enrolment + verification + backup codes", () => {
  it("full chain: enrol → verify → backup code → reuse rejected", async () => {
    const user = await makeUser(db, orgId, { email: `${uniq("mfa")}@test.demo` });
    const secret = authenticator.generateSecret();
    // Wrong code first: enrolment refuses.
    const bad = await enrolMfa(db, user.id, secret, "000000");
    expect(bad.ok).toBe(false);
    // Right code: enrols and returns 10 backup codes.
    const code = authenticator.generate(secret);
    const enrolled = await enrolMfa(db, user.id, secret, code);
    expect(enrolled.ok).toBe(true);
    expect(enrolled.backupCodes).toHaveLength(10);

    // Sign-in now needs MFA.
    const signedIn = await signIn(db, user.email, "test-password-2026");
    expect(signedIn.ok).toBe(true);
    if (!signedIn.ok) return;
    expect(signedIn.needsMfa).toBe(true);
    const ctx = await getSessionContext(db, signedIn.token);
    expect(ctx?.mfaPending).toBe(true);

    // TOTP verify clears the pending flag.
    const totpCode = authenticator.generate(secret);
    const verified = await verifyMfa(db, signedIn.token, totpCode);
    expect(verified.ok).toBe(true);
    const ctx2 = await getSessionContext(db, signedIn.token);
    expect(ctx2?.mfaPending).toBe(false);

    // Backup code: use once (fresh session), then reuse is rejected.
    const signedIn2 = await signIn(db, user.email, "test-password-2026");
    if (!signedIn2.ok) throw new Error("second sign-in failed");
    const backup = enrolled.backupCodes![0];
    const used = await verifyMfa(db, signedIn2.token, backup);
    expect(used.ok).toBe(true);
    const signedIn3 = await signIn(db, user.email, "test-password-2026");
    if (!signedIn3.ok) throw new Error("third sign-in failed");
    const reused = await verifyMfa(db, signedIn3.token, backup);
    expect(reused.ok).toBe(false);
  });

  it("wrong TOTP code is rejected", async () => {
    const user = await makeUser(db, orgId, { email: `${uniq("mfa2")}@test.demo` });
    const secret = authenticator.generateSecret();
    await enrolMfa(db, user.id, secret, authenticator.generate(secret));
    const signedIn = await signIn(db, user.email, "test-password-2026");
    if (!signedIn.ok) throw new Error("sign-in failed");
    const res = await verifyMfa(db, signedIn.token, "000000");
    expect(res.ok).toBe(false);
  });

  it("sessions expire: an expired token resolves to no context", async () => {
    const user = await makeUser(db, orgId, { email: `${uniq("exp")}@test.demo` });
    const { token } = await createSession(db, user.id);
    // Backdate the session past its expiry.
    await db.session.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const ctx = await getSessionContext(db, token);
    expect(ctx).toBeNull();
  });

  it("ctxFor helper builds a usable session context", async () => {
    const user = await makeUser(db, orgId, { email: `${uniq("ctx")}@test.demo` });
    const ctx = ctxFor(user, ["Clinician"]);
    expect(ctx.user.roles).toContain("Clinician");
    expect(ctx.mfaPending).toBe(false);
  });
});

// TOTP verification window (Dec 9 fix): otplib v12 defaults to window 0,
// so only the exact current 30-second step verified. The fix sets
// window ±1 on the authenticator instance (auth.ts), the single funnel
// for both enrolment confirm (enrolMfa) and sign-in verify (verifyMfa).
// `authenticator.generate` takes no epoch, and `hotp.generate` cannot
// build authenticator codes (it hashes the raw secret, while the
// authenticator base32-decodes it first), so codes for specific steps
// are computed directly with HMAC-SHA1 (RFC 6238) — verified to match
// `authenticator.generate` for the current step. Each code is generated
// and verified immediately, so a step boundary cannot fall between the two.
describe("TOTP verification window (±1 step)", () => {
  const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const codeForStepOffset = (secret: string, offsetSteps: number): string => {
    let bits = "";
    for (const c of secret.replace(/=+$/, "")) bits += B32.indexOf(c).toString(2).padStart(5, "0");
    const key = Buffer.from(bits.match(/.{1,8}/g)!.map((b) => parseInt(b.padEnd(8, "0"), 2)));
    const counter = Math.floor(Date.now() / 1000 / 30) + offsetSteps;
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64BE(BigInt(counter));
    const h = createHmac("sha1", key).update(buf).digest();
    const o = h[h.length - 1] & 0xf;
    return ((h.readUInt32BE(o) & 0x7fffffff) % 1000000).toString().padStart(6, "0");
  };

  it("a code from the previous step verifies", () => {
    const secret = authenticator.generateSecret();
    expect(verifyTotp(secret, codeForStepOffset(secret, -1))).toBe(true);
  });

  it("a code from the next step verifies", () => {
    const secret = authenticator.generateSecret();
    expect(verifyTotp(secret, codeForStepOffset(secret, 1))).toBe(true);
  });

  it("a code two steps away is rejected (both directions)", () => {
    const secret = authenticator.generateSecret();
    expect(verifyTotp(secret, codeForStepOffset(secret, -2))).toBe(false);
    expect(verifyTotp(secret, codeForStepOffset(secret, 2))).toBe(false);
  });

  it("enrolment confirm accepts a previous-step code (same funnel)", async () => {
    const user = await makeUser(db, orgId, { email: `${uniq("mfaw")}@test.demo` });
    const secret = authenticator.generateSecret();
    const enrolled = await enrolMfa(db, user.id, secret, codeForStepOffset(secret, -1));
    expect(enrolled.ok).toBe(true);
  });

  // The sign-in verify path is the exact code path the /api/auth/mfa/verify
  // route calls (decrypt the stored secret, verifyTotp, mark the session
  // verified) — the path the Dec 9 live proof exercised. Pin it here so a
  // regression in that funnel (not just in verifyTotp) fails the suite.
  it("sign-in verify accepts a previous-step code (same funnel)", async () => {
    const user = await makeUser(db, orgId, { email: `${uniq("mfav")}@test.demo` });
    const secret = authenticator.generateSecret();
    const enrolled = await enrolMfa(db, user.id, secret, authenticator.generate(secret));
    expect(enrolled.ok).toBe(true);
    const signedIn = await signIn(db, user.email, "test-password-2026");
    if (!signedIn.ok) throw new Error("sign-in failed");
    expect(signedIn.needsMfa).toBe(true);
    const verified = await verifyMfa(db, signedIn.token, codeForStepOffset(secret, -1));
    expect(verified.ok).toBe(true);
    const ctx = await getSessionContext(db, signedIn.token);
    expect(ctx?.mfaPending).toBe(false);
  });

  it("sign-in verify rejects a code two steps away", async () => {
    const user = await makeUser(db, orgId, { email: `${uniq("mfav2")}@test.demo` });
    const secret = authenticator.generateSecret();
    const enrolled = await enrolMfa(db, user.id, secret, authenticator.generate(secret));
    expect(enrolled.ok).toBe(true);
    const signedIn = await signIn(db, user.email, "test-password-2026");
    if (!signedIn.ok) throw new Error("sign-in failed");
    const res = await verifyMfa(db, signedIn.token, codeForStepOffset(secret, -2));
    expect(res.ok).toBe(false);
  });
});
