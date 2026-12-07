import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authenticator } from "otplib";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import { signIn, enrolMfa, verifyMfa, createSession, getSessionContext, hashPassword, verifyPassword } from "../src/lib/auth";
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
