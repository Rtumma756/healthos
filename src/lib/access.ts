// HealthOS tenant scoping — the server-side enforcement layer.
// Every org-owned query goes through one of these helpers:
//   * requireOrgAccess(ctx, orgId) — the caller's org must match.
//   * facilityIdsFor(ctx) — the facilities the caller may see
//     (Organization Admin sees all; everyone else sees only their
//     UserFacilityAccess rows).
//   * withTenant(db, orgId, fn) — runs fn inside a transaction with
//     `SET LOCAL app.tenant_id`, so the RLS policies in supabase/rls.sql
//     also bind for that transaction (defence in depth).
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTransactionRetry } from "./db";
import type { SessionContext } from "./auth";

export class TenantAccessError extends Error {
  constructor(message = "That record belongs to another organisation.") {
    super(message);
    this.name = "TenantAccessError";
  }
}

export function requireOrgAccess(ctx: SessionContext, organizationId: string): void {
  if (ctx.user.organizationId !== organizationId) throw new TenantAccessError();
}

/** Facility ids the caller may see. Admins see every facility in the org. */
export async function facilityIdsFor(db: PrismaClient, ctx: SessionContext): Promise<string[]> {
  if (ctx.user.roles.includes("Organization Admin")) {
    const rows = await db.facility.findMany({
      where: { organizationId: ctx.user.organizationId },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }
  const rows = await db.userFacilityAccess.findMany({
    where: { userId: ctx.user.id },
    select: { facilityId: true },
  });
  return rows.map((r) => r.facilityId);
}

export function requireFacilityAccess(ctx: SessionContext, allowedFacilityIds: string[], facilityId: string | null | undefined): void {
  if (!facilityId) return; // org-level record — org check already passed
  if (ctx.user.roles.includes("Organization Admin")) return;
  if (!allowedFacilityIds.includes(facilityId)) {
    throw new TenantAccessError("You do not have access to that facility.");
  }
}

/**
 * Where-clause for "tasks this caller may see": tasks at their facilities
 * PLUS organisation-wide tasks (facilityId NULL). A bare
 * `facilityId: { in: ids }` drops org-wide rows — SQL IN never matches
 * NULL — so an org-wide task was written (audit showed task.create) yet
 * invisible in the Tasks list, search, and dashboard counts, while still
 * reachable by id (the detail page only checks org + facility access,
 * which passes for NULL). Facility-scoped reads (facility detail,
 * facility delete guard) keep their exact-facility where and are
 * unaffected — an org-wide task correctly does not belong to any facility.
 */
export function taskScope(ctx: SessionContext, allowedFacilityIds: string[]): Prisma.TaskWhereInput {
  return {
    organizationId: ctx.user.organizationId,
    OR: [{ facilityId: { in: allowedFacilityIds } }, { facilityId: null }],
  };
}

/**
 * Run fn inside a transaction scoped to one tenant (SET LOCAL
 * app.tenant_id). RLS policies bind inside the transaction; outside it
 * the setting does not leak (SET LOCAL is transaction-scoped).
 */
export async function withTenant<T>(
  db: PrismaClient,
  organizationId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return withTransactionRetry(db, async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${organizationId}, true)`;
    return fn(tx);
  });
}
