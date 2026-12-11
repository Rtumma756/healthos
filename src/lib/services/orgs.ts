// HealthOS organisation / facility / location / department services.
// Shared by server actions AND tests. Every function takes the caller's
// SessionContext, enforces the permission matrix + tenant/facility scope
// server-side, and writes an audit event in the same transaction as the
// mutation. Deny by default: no permission = PermissionDeniedError.
import type { PrismaClient } from "@prisma/client";
import { withTransactionRetry } from "../db";
import type { SessionContext } from "../auth";
import { hasPermission, PermissionDeniedError } from "../permissions";
import { requireFacilityAccess, requireOrgAccess } from "../access";
import { writeAuditEvent } from "../audit";

type Db = PrismaClient;

function need(ctx: SessionContext, resource: string, action: string): void {
  if (!hasPermission(ctx.user.roles, resource, action)) {
    throw new PermissionDeniedError(`${resource}.${action}`);
  }
}

// Defence-in-depth (QA D4): the UI already guards blank names, but the
// service layer is the trust boundary — reject whitespace-only names
// here too instead of storing name: "".
function requireName(name: string, what = "facility"): void {
  if (!name || !name.trim()) throw new Error(`Give the ${what} a name.`);
}

export async function createFacility(
  db: Db,
  ctx: SessionContext,
  input: { name: string; kind: string; address?: string; phone?: string },
): Promise<{ id: string }> {
  need(ctx, "facilities", "create");
  requireName(input.name);
  const orgId = ctx.user.organizationId;
  const facility = await withTransactionRetry(db, async (tx) => {
    const created = await tx.facility.create({
      data: {
        organizationId: orgId,
        name: input.name.trim(),
        kind: input.kind,
        address: input.address?.trim() || null,
        phone: input.phone?.trim() || null,
      },
    });
    // The creator gets access to the facility they just created.
    await tx.userFacilityAccess.create({
      data: { organizationId: orgId, userId: ctx.user.id, facilityId: created.id },
    });
    await writeAuditEvent(tx, {
      organizationId: orgId,
      facilityId: created.id,
      actorId: ctx.user.id,
      action: "facility.create",
      entityType: "Facility",
      entityId: created.id,
      after: { name: created.name, kind: created.kind },
    });
    return created;
  });
  return { id: facility.id };
}

export async function updateFacility(
  db: Db,
  ctx: SessionContext,
  facilityId: string,
  input: { name: string; kind: string; address?: string; phone?: string },
): Promise<void> {
  need(ctx, "facilities", "update");
  requireName(input.name);
  const existing = await db.facility.findUnique({ where: { id: facilityId } });
  if (!existing) throw new Error("Facility not found.");
  requireOrgAccess(ctx, existing.organizationId);
  await withTransactionRetry(db, async (tx) => {
    await tx.facility.update({
      where: { id: facilityId },
      data: {
        name: input.name.trim(),
        kind: input.kind,
        address: input.address?.trim() || null,
        phone: input.phone?.trim() || null,
      },
    });
    await writeAuditEvent(tx, {
      organizationId: existing.organizationId,
      facilityId,
      actorId: ctx.user.id,
      action: "facility.update",
      entityType: "Facility",
      entityId: facilityId,
      before: { name: existing.name, kind: existing.kind },
      after: { name: input.name.trim(), kind: input.kind },
    });
  });
}

export async function deleteFacility(db: Db, ctx: SessionContext, facilityId: string): Promise<void> {
  need(ctx, "facilities", "delete");
  const existing = await db.facility.findUnique({ where: { id: facilityId } });
  if (!existing) throw new Error("Facility not found.");
  requireOrgAccess(ctx, existing.organizationId);
  const inUse = await db.task.count({ where: { facilityId } });
  if (inUse > 0) throw new Error("This facility still has tasks. Move or finish them first.");
  await withTransactionRetry(db, async (tx) => {
    await tx.facility.delete({ where: { id: facilityId } });
    await writeAuditEvent(tx, {
      organizationId: existing.organizationId,
      actorId: ctx.user.id,
      action: "facility.delete",
      entityType: "Facility",
      entityId: facilityId,
      before: { name: existing.name, kind: existing.kind },
    });
  });
}

export async function createLocation(
  db: Db,
  ctx: SessionContext,
  input: { facilityId: string; name: string; kind: string; parentId?: string },
): Promise<{ id: string }> {
  need(ctx, "locations", "create");
  requireName(input.name, "location");
  const facility = await db.facility.findUnique({ where: { id: input.facilityId } });
  if (!facility) throw new Error("Facility not found.");
  requireOrgAccess(ctx, facility.organizationId);
  const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
  requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), input.facilityId);
  const location = await withTransactionRetry(db, async (tx) => {
    const created = await tx.location.create({
      data: {
        organizationId: facility.organizationId,
        facilityId: input.facilityId,
        name: input.name.trim(),
        kind: input.kind,
        parentId: input.parentId || null,
      },
    });
    await writeAuditEvent(tx, {
      organizationId: facility.organizationId,
      facilityId: input.facilityId,
      actorId: ctx.user.id,
      action: "location.create",
      entityType: "Location",
      entityId: created.id,
      after: { name: created.name, kind: created.kind },
    });
    return created;
  });
  return { id: location.id };
}

export async function createDepartment(
  db: Db,
  ctx: SessionContext,
  input: { facilityId: string; name: string },
): Promise<{ id: string }> {
  need(ctx, "departments", "create");
  requireName(input.name, "department");
  const facility = await db.facility.findUnique({ where: { id: input.facilityId } });
  if (!facility) throw new Error("Facility not found.");
  requireOrgAccess(ctx, facility.organizationId);
  const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
  requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), input.facilityId);
  const department = await withTransactionRetry(db, async (tx) => {
    const created = await tx.department.create({
      data: {
        organizationId: facility.organizationId,
        facilityId: input.facilityId,
        name: input.name.trim(),
      },
    });
    await writeAuditEvent(tx, {
      organizationId: facility.organizationId,
      facilityId: input.facilityId,
      actorId: ctx.user.id,
      action: "department.create",
      entityType: "Department",
      entityId: created.id,
      after: { name: created.name },
    });
    return created;
  });
  return { id: department.id };
}
