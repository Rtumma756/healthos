// Self-registration tests (Dec 10, 2026) — the PENDING default,
// the admin approve/reject review, and the approved account's path
// through the EXISTING MFA enrolment flow to a working sign-in.
// Runs against TEST_DATABASE_URL with throwaway orgs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authenticator } from "otplib";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import {
  signIn,
  enrolMfa,
  verifyMfa,
  getSessionContext,
  PENDING_SIGNIN_MESSAGE,
} from "../src/lib/auth";
import {
  DEFAULT_APPROVAL_ROLE,
  approveRegistration,
  listPendingRegistrations,
  registerAccount,
  rejectRegistration,
  validateRegistrationInput,
} from "../src/lib/services/registration";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  // Facilities the auto-match can resolve: the default registration
  // request in this file is "Maple Grove LTC" (D3 — approval grants
  // the matched facility when the admin picks none explicitly).
  await db.facility.create({ data: { organizationId: orgId, name: "Maple Grove LTC", kind: "ltc" } });
  await db.facility.create({ data: { organizationId: orgId, name: "Riverside Clinic", kind: "clinic" } });
  // The seeded roles for the review: an admin to approve/reject, and
  // the roles an approval can assign. (makeUser creates a role row
  // when asked; the built-in names match the permission matrix.)
  await makeUser(db, orgId, { email: `${uniq("reg-admin")}@test.demo`, role: "Organization Admin" });
  for (const role of ["Auditor", "Reception", "Clinician"]) {
    await db.role.upsert({
      where: { organizationId_name: { organizationId: orgId, name: role } },
      update: {},
      create: { organizationId: orgId, name: role, builtIn: true },
    });
  }
});

afterAll(async () => {
  await db.$disconnect();
});

async function adminCtx() {
  const admin = await db.user.findFirst({
    where: { organizationId: orgId, userRoles: { some: { role: { name: "Organization Admin" } } } },
  });
  if (!admin) throw new Error("admin user missing");
  return ctxFor(admin, ["Organization Admin"]);
}

// Every registration in this file joins this file's throwaway org
// (the service's organizationId seam) — never another file's org.
function register(input: ReturnType<typeof validInput>) {
  return registerAccount(db, input, { organizationId: orgId });
}

function validInput(overrides: Partial<{ name: string; email: string; password: string; facilityRequest: string }> = {}) {
  return {
    name: "Priya Nair",
    email: `${uniq("reg")}@test.demo`,
    password: "correct-horse-battery-staple",
    facilityRequest: "Maple Grove LTC",
    ...overrides,
  };
}

describe("registration validation", () => {
  it("flags a missing name, a bad email, a short password, and a missing facility request", () => {
    const errors = validateRegistrationInput({ name: "", email: "not-an-email", password: "short", facilityRequest: "" });
    expect(errors.name).toMatch(/full name/i);
    expect(errors.email).toMatch(/email/i);
    expect(errors.password).toMatch(/12 characters/);
    expect(errors.facilityRequest).toMatch(/clinic or care home/i);
  });

  it("accepts a complete, valid request", () => {
    expect(validateRegistrationInput(validInput())).toEqual({});
  });

  it("rejects a duplicate email without saying which state it is in", async () => {
    const input = validInput();
    const first = await register(input);
    expect(first.ok).toBe(true);
    const second = await register(input);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error).toMatch(/already exists/i);
  });
});

describe("pending accounts cannot sign in", () => {
  it("registers as pending and sign-in refuses with the plain-words message", async () => {
    const input = validInput();
    const res = await register(input);
    expect(res.ok).toBe(true);
    const user = await db.user.findUnique({ where: { email: input.email.toLowerCase() } });
    expect(user?.status).toBe("pending");
    expect(user?.registrationRequest).toBe("Maple Grove LTC");
    const signin = await signIn(db, input.email, input.password);
    expect(signin.ok).toBe(false);
    if (!signin.ok) expect(signin.error).toBe(PENDING_SIGNIN_MESSAGE);
  });

  it("a pending account appears on the admin review list", async () => {
    const input = validInput();
    await register(input);
    const pending = await listPendingRegistrations(db, orgId);
    expect(pending.some((p) => p.email === input.email.toLowerCase())).toBe(true);
  });
});

describe("admin approve → MFA enrolment → sign-in", () => {
  it("approves with the default (lowest-privilege) role, then MFA enrolment makes sign-in work", async () => {
    const input = validInput();
    const created = await register(input);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const admin = await adminCtx();

    const approved = await approveRegistration(db, admin, created.userId);
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.role).toBe(DEFAULT_APPROVAL_ROLE);
    expect(DEFAULT_APPROVAL_ROLE).toBe("Auditor");

    const user = await db.user.findUnique({
      where: { id: created.userId },
      include: { userRoles: { include: { role: true } } },
    });
    expect(user?.status).toBe("active");
    expect(user?.userRoles.map((ur) => ur.role.name)).toEqual(["Auditor"]);
    // No longer pending: gone from the review list.
    const pending = await listPendingRegistrations(db, orgId);
    expect(pending.some((p) => p.id === created.userId)).toBe(false);

    // First sign-in after approval: no MFA yet, so the app forces
    // enrolment (needsMfa=false, mfaEnabled=false).
    const signedIn = await signIn(db, input.email, input.password);
    expect(signedIn.ok).toBe(true);
    if (!signedIn.ok) return;
    expect(signedIn.needsMfa).toBe(false);
    const before = await db.user.findUnique({ where: { id: created.userId } });
    expect(before?.mfaEnabled).toBe(false);

    // The EXISTING enrolment flow, then sign-in needs MFA and the
    // TOTP code clears it — the full chain to a working sign-in.
    const secret = authenticator.generateSecret();
    const enrolled = await enrolMfa(db, created.userId, secret, authenticator.generate(secret));
    expect(enrolled.ok).toBe(true);
    const signedIn2 = await signIn(db, input.email, input.password);
    expect(signedIn2.ok).toBe(true);
    if (!signedIn2.ok) return;
    expect(signedIn2.needsMfa).toBe(true);
    const verified = await verifyMfa(db, signedIn2.token, authenticator.generate(secret));
    expect(verified.ok).toBe(true);
    const ctx = await getSessionContext(db, signedIn2.token);
    expect(ctx?.mfaPending).toBe(false);
  });

  it("approves with the role the admin picks", async () => {
    const input = validInput();
    const created = await register(input);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const approved = await approveRegistration(db, await adminCtx(), created.userId, "Reception");
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.role).toBe("Reception");
    const user = await db.user.findUnique({
      where: { id: created.userId },
      include: { userRoles: { include: { role: true } } },
    });
    expect(user?.userRoles.map((ur) => ur.role.name)).toEqual(["Reception"]);
  });

  it("a non-admin cannot approve", async () => {
    const input = validInput();
    const created = await register(input);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const clinician = await makeUser(db, orgId, { role: "Clinician" });
    await expect(
      approveRegistration(db, ctxFor(clinician, ["Clinician"]), created.userId),
    ).rejects.toThrow(/does not allow|Permission denied/i);
  });

  it("approving an account that is not pending fails", async () => {
    const input = validInput();
    const created = await register(input);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const admin = await adminCtx();
    const first = await approveRegistration(db, admin, created.userId);
    expect(first.ok).toBe(true);
    const second = await approveRegistration(db, admin, created.userId);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error).toMatch(/not waiting for approval/i);
  });
});

describe("admin reject", () => {
  it("rejects, and the account cannot sign in (generic message — no reason is leaked)", async () => {
    const input = validInput();
    const created = await register(input);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const rejected = await rejectRegistration(db, await adminCtx(), created.userId, "Not a staff member.");
    expect(rejected.ok).toBe(true);
    const signin = await signIn(db, input.email, input.password);
    expect(signin.ok).toBe(false);
    if (!signin.ok) {
      expect(signin.error).toBe("Invalid email or password.");
      expect(signin.error).not.toBe(PENDING_SIGNIN_MESSAGE);
    }
  });

  it("a non-admin cannot reject", async () => {
    const input = validInput();
    const created = await register(input);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const clinician = await makeUser(db, orgId, { role: "Clinician" });
    await expect(
      rejectRegistration(db, ctxFor(clinician, ["Clinician"]), created.userId),
    ).rejects.toThrow(/does not allow|Permission denied/i);
  });

  it("a rejected person can ask again — re-registration re-opens the request as pending", async () => {
    const input = validInput();
    const created = await register(input);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const rejected = await rejectRegistration(db, await adminCtx(), created.userId);
    expect(rejected.ok).toBe(true);
    const again = await register({ ...input, facilityRequest: "Riverside Clinic" });
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.reopened).toBe(true);
    const user = await db.user.findUnique({ where: { id: created.userId } });
    expect(user?.status).toBe("pending");
    expect(user?.registrationRequest).toBe("Riverside Clinic");
    const signin = await signIn(db, input.email, input.password);
    expect(signin.ok).toBe(false);
    if (!signin.ok) expect(signin.error).toBe(PENDING_SIGNIN_MESSAGE);
  });
});

describe("registration audit events", () => {
  it("writes auth.register, auth.approve, and auth.reject events with the right actors", async () => {
    const admin = await adminCtx();
    const regInput = validInput();
    const created = await register(regInput);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const regEvents = await db.auditEvent.findMany({
      where: { organizationId: orgId, action: "auth.register", entityId: created.userId },
    });
    expect(regEvents).toHaveLength(1);
    expect(regEvents[0]?.actorId).toBe(created.userId);

    const approved = await approveRegistration(db, admin, created.userId);
    expect(approved.ok).toBe(true);
    const approveEvents = await db.auditEvent.findMany({
      where: { organizationId: orgId, action: "auth.approve", entityId: created.userId },
    });
    expect(approveEvents).toHaveLength(1);
    expect(approveEvents[0]?.actorId).toBe(admin.user.id);

    const reg2 = validInput();
    const created2 = await register(reg2);
    expect(created2.ok).toBe(true);
    if (!created2.ok) return;
    const rejected = await rejectRegistration(db, admin, created2.userId, "Duplicate request.");
    expect(rejected.ok).toBe(true);
    const rejectEvents = await db.auditEvent.findMany({
      where: { organizationId: orgId, action: "auth.reject", entityId: created2.userId },
    });
    expect(rejectEvents).toHaveLength(1);
    expect(rejectEvents[0]?.actorId).toBe(admin.user.id);
  });
});
