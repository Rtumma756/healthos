// Self-registration (Dec 10, 2026) — the only way a new account is
// created outside admin provisioning. Safe default: a new account
// starts PENDING and cannot sign in until an Organization Admin
// approves it (see signIn in src/lib/auth.ts, which rejects pending
// accounts with a plain-words message). Approval assigns a role —
// the lowest-privilege role (Auditor, read-only) unless the admin
// picks one — AND at least one facility: an approved account with no
// facility access sees nothing (D3, Dec 10 QA — the account saw "0
// facilities you can see", 0 referrals, and could not book). The
// admin picks facilities on the approval form; the free-text facility
// request is matched to a facility and pre-selected when it matches
// exactly (case-insensitive, trimmed, single unambiguous match only).
// Approving with no facility is refused — a blind approved account is
// exactly the bug. Facilities can also be granted/revoked afterwards
// (setUserFacilities, same Organization Admin gate, audited), which
// repairs accounts approved before this fix. The approved user then
// goes through the EXISTING MFA enrolment flow (/auth/mfa/setup)
// before first sign-in completes; nothing here builds a parallel auth
// system. Every step writes a hash-chained audit event
// (auth.register, auth.approve, auth.reject, users.facilities). No
// real PHI is collected or stored here — name, email, and a free-text
// facility/organisation request.
import type { PrismaClient } from "@prisma/client";
import { withTransactionRetry } from "../db";
import { hashPassword, validatePassword, type SessionContext } from "../auth";
import { writeAuditEvent } from "../audit";
import { ROLES, requirePermission } from "../permissions";

// Lowest-privilege role in the capability matrix: read-only. A new
// user gets this unless the approving admin picks another role.
export const DEFAULT_APPROVAL_ROLE = "Auditor" as const;

export const PENDING_STATUS = "pending";

export interface RegistrationInput {
  name: string;
  email: string;
  password: string;
  facilityRequest: string;
}

export type FieldErrors = Record<string, string>;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateRegistrationInput(input: RegistrationInput): FieldErrors {
  const errors: FieldErrors = {};
  if (!input.name || input.name.trim().length === 0) {
    errors.name = "Enter your full name.";
  }
  if (!input.email || input.email.trim().length === 0) {
    errors.email = "Enter your email address.";
  } else if (!EMAIL_RE.test(input.email.trim())) {
    errors.email = "That email address does not look right. Check it and try again.";
  }
  const passwordError = validatePassword(input.password ?? "");
  if (passwordError) errors.password = passwordError;
  if (!input.facilityRequest || input.facilityRequest.trim().length === 0) {
    errors.facilityRequest = "Tell us which clinic or care home you work for.";
  }
  return errors;
}

/** The organisation a self-registered account joins: the oldest one.
 *  HealthOS runs one organisation per deployment today (Maple Grove
 *  Care Group); if more ever exist, registration joins the first and
 *  the admin review still gates every account. */
export async function getDefaultOrganization(db: PrismaClient) {
  return db.organization.findFirst({ orderBy: { createdAt: "asc" } });
}

export type RegisterResult =
  | { ok: true; userId: string; reopened: boolean }
  | { ok: false; errors?: FieldErrors; error?: string };

// organizationId is a seam for tests (and a future multi-org form):
// the public route omits it and registration joins the default
// (oldest) organisation. Tests pass their throwaway org so a shared
// test database never routes a registration into another file's org.
export async function registerAccount(
  db: PrismaClient,
  input: RegistrationInput,
  opts?: { organizationId?: string },
): Promise<RegisterResult> {
  const errors = validateRegistrationInput(input);
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const facilityRequest = input.facilityRequest.trim();

  const org = opts?.organizationId
    ? await db.organization.findUnique({ where: { id: opts.organizationId } })
    : await getDefaultOrganization(db);
  if (!org) {
    return {
      ok: false,
      error: opts?.organizationId
        ? "That organisation was not found."
        : "No organisation is set up yet. Ask your Organization Admin.",
    };
  }

  const existing = await db.user.findUnique({ where: { email } });
  if (existing && existing.status !== "rejected") {
    // Pending, active, invited, or suspended: the email is taken. The
    // wording does not say which, so registration never confirms
    // whether an email has an account.
    return {
      ok: false,
      error: "An account with this email already exists. If it is waiting for approval, ask your Organization Admin.",
    };
  }

  const passwordHash = hashPassword(input.password);
  if (existing) {
    // Rejected before: re-open the request as pending with the new
    // details, instead of leaving the person locked out forever.
    const user = await db.user.update({
      where: { id: existing.id },
      data: {
        name,
        passwordHash,
        registrationRequest: facilityRequest,
        status: PENDING_STATUS,
        mfaEnabled: false,
        mfaSecret: null,
      },
    });
    await writeAuditEvent(db, {
      organizationId: org.id,
      actorId: user.id,
      action: "auth.register",
      entityType: "User",
      entityId: user.id,
      after: { email, name, requestedFacility: facilityRequest, reopened: true },
    });
    return { ok: true, userId: user.id, reopened: true };
  }

  const user = await db.user.create({
    data: {
      organizationId: org.id,
      name,
      email,
      passwordHash,
      status: PENDING_STATUS,
      registrationRequest: facilityRequest,
    },
  });
  await writeAuditEvent(db, {
    organizationId: org.id,
    actorId: user.id,
    action: "auth.register",
    entityType: "User",
    entityId: user.id,
    after: { email, name, requestedFacility: facilityRequest },
  });
  return { ok: true, userId: user.id, reopened: false };
}

export interface PendingRegistration {
  id: string;
  name: string;
  email: string;
  registrationRequest: string | null;
  createdAt: Date;
  /** Facility the free-text request matched exactly, or null when it
   *  matched nothing (or matched more than one). The approval form
   *  pre-selects this; the admin still chooses explicitly. */
  matchedFacilityId: string | null;
}

export interface FacilityOption {
  id: string;
  name: string;
}

/** Facilities of one organisation, by name — the approval form's
 *  picker and the facility-assignment control both list these. */
export async function listOrganizationFacilities(
  db: PrismaClient,
  organizationId: string,
): Promise<FacilityOption[]> {
  const rows = await db.facility.findMany({
    where: { organizationId },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  return rows;
}

/** Facilities one user can see (their UserFacilityAccess rows), by
 *  name — what the organisation page shows per person. */
export async function listUserFacilities(
  db: PrismaClient,
  organizationId: string,
  userId: string,
): Promise<FacilityOption[]> {
  const rows = await db.userFacilityAccess.findMany({
    where: { organizationId, userId },
    include: { facility: { select: { id: true, name: true } } },
    orderBy: { facility: { name: "asc" } },
  });
  return rows.map((r) => ({ id: r.facility.id, name: r.facility.name }));
}

function normalizeFacilityName(value: string): string {
  return value.trim().toLowerCase();
}

/** Match a free-text facility request to a facility: exact name
 *  match, case-insensitive, trimmed — and only when exactly one
 *  facility in the org matches. No match, or two facilities that
 *  differ only by case/spelling, returns null so the admin chooses
 *  explicitly instead of the system guessing. */
export function matchFacilityRequest(
  facilities: FacilityOption[],
  request: string | null | undefined,
): FacilityOption | null {
  const wanted = normalizeFacilityName(request ?? "");
  if (!wanted) return null;
  const matches = facilities.filter((f) => normalizeFacilityName(f.name) === wanted);
  return matches.length === 1 ? matches[0]! : null;
}

export async function listPendingRegistrations(
  db: PrismaClient,
  organizationId: string,
): Promise<PendingRegistration[]> {
  const [rows, facilities] = await Promise.all([
    db.user.findMany({
      where: { organizationId, status: PENDING_STATUS },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, email: true, registrationRequest: true, createdAt: true },
    }),
    listOrganizationFacilities(db, organizationId),
  ]);
  return rows.map((u) => ({
    ...u,
    matchedFacilityId: matchFacilityRequest(facilities, u.registrationRequest)?.id ?? null,
  }));
}

function requireApprover(admin: SessionContext): void {
  // Organization Admin is the only role with users.update in the
  // matrix (Facility Manager can only read users); hasPermission
  // returns true for Organization Admin on every resource/action.
  requirePermission(admin.user.roles, "users", "update");
}

export type ReviewResult =
  | { ok: true; role?: string; facilities?: string[] }
  | { ok: false; error: string };

/** Approve a pending account: role + at least one facility, all in
 *  one transaction with the audit event, so an approval can never
 *  land half-done. `opts.facilityIds` is the admin's explicit choice
 *  from the approval form: when it is present (even empty) it is
 *  honoured as-is — an empty explicit choice is refused, never
 *  silently filled in. When it is omitted, the free-text facility
 *  request is matched exactly (see matchFacilityRequest); when that
 *  matches nothing, approval is refused with a plain-words message
 *  telling the admin to pick a facility. */
export async function approveRegistration(
  db: PrismaClient,
  admin: SessionContext,
  userId: string,
  roleName?: string,
  opts?: { facilityIds?: string[] },
): Promise<ReviewResult> {
  requireApprover(admin);
  const role = (roleName ?? "").trim() || DEFAULT_APPROVAL_ROLE;
  if (!(ROLES as readonly string[]).includes(role)) {
    return { ok: false, error: "That role does not exist. Pick one from the list." };
  }
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user || user.organizationId !== admin.user.organizationId) {
    return { ok: false, error: "That account was not found." };
  }
  if (user.status !== PENDING_STATUS) {
    return { ok: false, error: "This account is not waiting for approval." };
  }
  const roleRow = await db.role.findFirst({
    where: { organizationId: user.organizationId, name: role },
  });
  if (!roleRow) {
    return { ok: false, error: "That role does not exist in this organisation." };
  }
  const facilities = await listOrganizationFacilities(db, user.organizationId);
  const byId = new Map(facilities.map((f) => [f.id, f]));
  let granted: FacilityOption[];
  if (opts?.facilityIds !== undefined) {
    // Explicit choice from the approval form — honour it as-is.
    const chosen = [...new Set(opts.facilityIds.map((id) => id.trim()).filter(Boolean))];
    if (chosen.length === 0) {
      return {
        ok: false,
        error: "Pick at least one facility — without one this account sees nothing after approval.",
      };
    }
    const unknown = chosen.find((id) => !byId.has(id));
    if (unknown) {
      return { ok: false, error: "One of the facilities chosen no longer exists. Pick again." };
    }
    granted = chosen.map((id) => byId.get(id)!);
  } else {
    const matched = matchFacilityRequest(facilities, user.registrationRequest);
    if (!matched) {
      return {
        ok: false,
        error: "Pick at least one facility — nothing matched what this person asked for, and without one the account sees nothing after approval.",
      };
    }
    granted = [matched];
  }
  await withTransactionRetry(db, async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { status: "active" } });
    await tx.userRole.create({
      data: { userId: user.id, roleId: roleRow.id, grantedBy: admin.user.id },
    });
    await tx.membership.upsert({
      where: { organizationId_userId: { organizationId: user.organizationId, userId: user.id } },
      update: { status: "active" },
      create: { organizationId: user.organizationId, userId: user.id, status: "active" },
    });
    await tx.userFacilityAccess.createMany({
      data: granted.map((f) => ({
        organizationId: user.organizationId,
        userId: user.id,
        facilityId: f.id,
      })),
      skipDuplicates: true,
    });
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      actorId: admin.user.id,
      action: "auth.approve",
      entityType: "User",
      entityId: user.id,
      before: { status: PENDING_STATUS },
      after: { status: "active", role, facilities: granted.map((f) => f.name) },
    });
  });
  return { ok: true, role, facilities: granted.map((f) => f.name) };
}

export type FacilityAssignmentResult =
  | { ok: true; facilities: string[] }
  | { ok: false; error: string };

/** Grant/revoke facility access for an already-approved user — the
 *  repair path for accounts approved before the D3 fix, and for
 *  access changes afterwards. Same Organization Admin gate as
 *  approval; the full replacement (old rows out, new rows in) and
 *  the audit event land in one transaction. An empty list is a
 *  legitimate explicit choice (remove all access — the account then
 *  sees nothing until facilities are granted again); it is audited
 *  as such, never silent. */
export async function setUserFacilities(
  db: PrismaClient,
  admin: SessionContext,
  userId: string,
  facilityIds: string[],
): Promise<FacilityAssignmentResult> {
  requireApprover(admin);
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user || user.organizationId !== admin.user.organizationId) {
    return { ok: false, error: "That account was not found." };
  }
  if (user.status !== "active") {
    return { ok: false, error: "Approve the account first — facilities are granted at approval or after the account is active." };
  }
  const facilities = await listOrganizationFacilities(db, user.organizationId);
  const byId = new Map(facilities.map((f) => [f.id, f]));
  const chosen = [...new Set(facilityIds.map((id) => id.trim()).filter(Boolean))];
  const unknown = chosen.find((id) => !byId.has(id));
  if (unknown) {
    return { ok: false, error: "One of the facilities chosen no longer exists. Pick again." };
  }
  const granted = chosen.map((id) => byId.get(id)!);
  const before = await listUserFacilities(db, user.organizationId, user.id);
  await withTransactionRetry(db, async (tx) => {
    await tx.userFacilityAccess.deleteMany({ where: { userId: user.id } });
    if (granted.length > 0) {
      await tx.userFacilityAccess.createMany({
        data: granted.map((f) => ({
          organizationId: user.organizationId,
          userId: user.id,
          facilityId: f.id,
        })),
      });
    }
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      actorId: admin.user.id,
      action: "users.facilities",
      entityType: "User",
      entityId: user.id,
      before: { facilities: before.map((f) => f.name) },
      after: { facilities: granted.map((f) => f.name) },
    });
  });
  return { ok: true, facilities: granted.map((f) => f.name) };
}

export async function rejectRegistration(
  db: PrismaClient,
  admin: SessionContext,
  userId: string,
  reason?: string,
): Promise<ReviewResult> {
  requireApprover(admin);
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user || user.organizationId !== admin.user.organizationId) {
    return { ok: false, error: "That account was not found." };
  }
  if (user.status !== PENDING_STATUS) {
    return { ok: false, error: "This account is not waiting for approval." };
  }
  const cleanReason = (reason ?? "").trim() || null;
  await withTransactionRetry(db, async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { status: "rejected" } });
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      actorId: admin.user.id,
      action: "auth.reject",
      entityType: "User",
      entityId: user.id,
      before: { status: PENDING_STATUS },
      after: { status: "rejected", reason: cleanReason },
    });
  });
  return { ok: true };
}
