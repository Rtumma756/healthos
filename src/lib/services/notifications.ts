// HealthOS notifications — Phase 2. In-app delivery ONLY (always-free
// rule: no email/SMS, no external provider). Notification text is a
// POINTER to a record only — never health details (PHIPA discipline).
// Every creation runs inside the caller's transaction where one exists,
// next to the mutation it announces; reads are scoped to the recipient.
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTransactionRetry } from "../db";
import type { SessionContext } from "../auth";
import { writeAuditEvent } from "../audit";

type Db = PrismaClient | Prisma.TransactionClient;

export interface NotifyInput {
  userId: string;
  kind?: string;
  text: string;
  targetScreen?: string;
  targetEntityId?: string;
}

export async function createNotification(db: Db, organizationId: string, actorId: string | null, input: NotifyInput): Promise<void> {
  await db.notification.create({
    data: {
      organizationId,
      userId: input.userId,
      kind: input.kind ?? "info",
      text: input.text,
      targetScreen: input.targetScreen ?? null,
      targetEntityId: input.targetEntityId ?? null,
    },
  });
  await writeAuditEvent(db, {
    organizationId,
    actorId,
    action: "notification.create",
    entityType: "Notification",
    after: { userId: input.userId, kind: input.kind ?? "info" },
  });
}

/** Facility managers + org admins for a facility (or the whole org
 *  when facilityId is null). Used for escalation / needs-review alerts. */
export async function managerUserIds(db: Db, organizationId: string, facilityId: string | null): Promise<string[]> {
  const roles = await db.role.findMany({
    where: { organizationId, name: { in: ["Facility Manager", "Organization Admin"] } },
    select: { id: true, name: true },
  });
  const roleIds = roles.map((r) => r.id);
  if (roleIds.length === 0) return [];
  const links = await db.userRole.findMany({ where: { roleId: { in: roleIds } }, select: { userId: true, roleId: true } });
  const adminRoleId = roles.find((r) => r.name === "Organization Admin")?.id;
  let userIds = links.filter((l) => l.roleId === adminRoleId).map((l) => l.userId);
  if (facilityId) {
    const managerRoleId = roles.find((r) => r.name === "Facility Manager")?.id;
    const managerIds = links.filter((l) => l.roleId === managerRoleId).map((l) => l.userId);
    if (managerIds.length > 0) {
      const access = await db.userFacilityAccess.findMany({
        where: { organizationId, facilityId, userId: { in: managerIds } },
        select: { userId: true },
      });
      userIds = [...userIds, ...access.map((a) => a.userId)];
    }
  } else {
    userIds = [...userIds, ...links.map((l) => l.userId)];
  }
  return [...new Set(userIds)];
}

export async function notifyManagers(
  db: Db,
  organizationId: string,
  actorId: string | null,
  facilityId: string | null,
  text: string,
  targetScreen?: string,
  targetEntityId?: string,
): Promise<void> {
  const ids = await managerUserIds(db, organizationId, facilityId);
  for (const userId of ids) {
    if (userId === actorId) continue;
    await createNotification(db, organizationId, actorId, { userId, kind: "warning", text, targetScreen, targetEntityId });
  }
}

/** Unread count for the header nav badge. */
export async function unreadNotificationCount(db: PrismaClient, ctx: SessionContext): Promise<number> {
  return db.notification.count({
    where: { organizationId: ctx.user.organizationId, userId: ctx.user.id, read: false },
  });
}

export async function markNotificationRead(db: PrismaClient, ctx: SessionContext, notificationId: string): Promise<void> {
  const n = await db.notification.findUnique({ where: { id: notificationId } });
  if (!n || n.organizationId !== ctx.user.organizationId || n.userId !== ctx.user.id) {
    throw new Error("Notification not found.");
  }
  if (n.read) return;
  await withTransactionRetry(db, async (tx) => {
    await tx.notification.update({ where: { id: notificationId }, data: { read: true, readAt: new Date() } });
    await writeAuditEvent(tx, {
      organizationId: n.organizationId,
      actorId: ctx.user.id,
      action: "notification.read",
      entityType: "Notification",
      entityId: notificationId,
    });
  });
}

export async function markAllNotificationsRead(db: PrismaClient, ctx: SessionContext): Promise<number> {
  const res = await withTransactionRetry(db, async (tx) => {
    const updated = await tx.notification.updateMany({
      where: { organizationId: ctx.user.organizationId, userId: ctx.user.id, read: false },
      data: { read: true, readAt: new Date() },
    });
    await writeAuditEvent(tx, {
      organizationId: ctx.user.organizationId,
      actorId: ctx.user.id,
      action: "notification.read-all",
      entityType: "Notification",
      after: { markedRead: updated.count },
    });
    return updated.count;
  });
  return res;
}
