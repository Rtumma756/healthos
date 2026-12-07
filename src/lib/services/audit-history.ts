// Audit-history queries — Phase 2 deepening of the /app/audit page.
// Filters (action, actor, entity type, date range) + per-entity
// history for document / task / workflow detail pages. Read-only:
// the chain-status display and the MFA-gated export are unchanged.
import type { PrismaClient } from "@prisma/client";
import type { SessionContext } from "../auth";
import { requireOrgAccess } from "../access";

export interface AuditFilters {
  action?: string;
  actorId?: string;
  entityType?: string;
  from?: Date;
  to?: Date;
  q?: string;
}

export async function queryAuditEvents(
  db: PrismaClient,
  ctx: SessionContext,
  filters: AuditFilters,
  take = 100,
) {
  const where: {
    organizationId: string;
    action?: { contains: string; mode: "insensitive" };
    actorId?: string;
    entityType?: string;
    createdAt?: { gte?: Date; lte?: Date };
  } = { organizationId: ctx.user.organizationId };
  if (filters.action) where.action = { contains: filters.action, mode: "insensitive" };
  if (filters.actorId) where.actorId = filters.actorId;
  if (filters.entityType) where.entityType = filters.entityType;
  if (filters.from || filters.to) {
    where.createdAt = {};
    if (filters.from) where.createdAt.gte = filters.from;
    if (filters.to) where.createdAt.lte = filters.to;
  }
  return db.auditEvent.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take,
    include: { actor: { select: { id: true, name: true } } },
  });
}

/** History for one entity: audit events that name it directly, plus
 *  (for documents) events on its AI jobs/results, and (for workflows)
 *  events on the instance itself. */
export async function getEntityAuditEvents(
  db: PrismaClient,
  ctx: SessionContext,
  entityType: string,
  entityId: string,
  extraEntityIds: { entityType: string; entityId: string }[] = [],
) {
  requireOrgAccess(ctx, ctx.user.organizationId);
  const or = [{ entityType, entityId }, ...extraEntityIds.map((e) => ({ entityType: e.entityType, entityId: e.entityId }))];
  return db.auditEvent.findMany({
    where: { organizationId: ctx.user.organizationId, OR: or },
    orderBy: { createdAt: "asc" },
    include: { actor: { select: { id: true, name: true } } },
  });
}

/** Distinct actors in the org (for the audit filter dropdown). */
export async function auditActors(db: PrismaClient, ctx: SessionContext) {
  const rows = await db.auditEvent.findMany({
    where: { organizationId: ctx.user.organizationId, actorId: { not: null } },
    select: { actorId: true, actor: { select: { name: true } } },
    distinct: ["actorId"],
    take: 100,
  });
  const map = new Map<string, string>();
  for (const r of rows) if (r.actorId) map.set(r.actorId, r.actor?.name ?? "Unknown");
  return [...map.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Distinct entity types in the org (for the audit filter dropdown). */
export async function auditEntityTypes(db: PrismaClient, ctx: SessionContext): Promise<string[]> {
  const rows = await db.auditEvent.findMany({
    where: { organizationId: ctx.user.organizationId },
    select: { entityType: true },
    distinct: ["entityType"],
    take: 100,
  });
  return [...new Set(rows.map((r) => r.entityType))].sort();
}
