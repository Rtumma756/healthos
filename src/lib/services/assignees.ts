// Task assignee scoping — Phase 2 fix for the Phase 1 D8 note.
// Assignee dropdowns must list ONLY users with access to the task's
// facility. Organisation Admins count as having access everywhere
// (their role is org-wide); everyone else needs a UserFacilityAccess
// row for that facility. For an organisation-wide task (no facility)
// every org user is in scope. Enforced server-side in the task service,
// not just in the UI.
import type { Prisma, PrismaClient } from "@prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

export interface AssigneeOption {
  id: string;
  name: string;
  facilityIds: string[];
}

export async function listAssigneesForFacility(
  db: Db,
  organizationId: string,
  facilityId: string | null,
): Promise<AssigneeOption[]> {
  const users = await db.user.findMany({
    where: { organizationId, status: "active" },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  if (users.length === 0) return [];
  const [access, userRoles] = await Promise.all([
    db.userFacilityAccess.findMany({
      where: { organizationId, userId: { in: users.map((u) => u.id) } },
      select: { userId: true, facilityId: true },
    }),
    db.userRole.findMany({
      where: { userId: { in: users.map((u) => u.id) } },
      select: { userId: true, role: { select: { name: true } } },
    }),
  ]);
  const accessByUser = new Map<string, string[]>();
  for (const a of access) {
    const list = accessByUser.get(a.userId) ?? [];
    list.push(a.facilityId);
    accessByUser.set(a.userId, list);
  }
  const isAdmin = new Set(userRoles.filter((ur) => ur.role.name === "Organization Admin").map((ur) => ur.userId));
  return users
    .filter((u) => {
      if (!facilityId) return true;
      if (isAdmin.has(u.id)) return true;
      return (accessByUser.get(u.id) ?? []).includes(facilityId);
    })
    .map((u) => ({ id: u.id, name: u.name, facilityIds: accessByUser.get(u.id) ?? [] }));
}

/** Throw unless the user may be assigned a task at this facility. */
export async function requireAssigneeInScope(
  db: Db,
  organizationId: string,
  assigneeId: string,
  facilityId: string | null,
): Promise<void> {
  const user = await db.user.findUnique({ where: { id: assigneeId } });
  if (!user || user.organizationId !== organizationId) {
    throw new Error("Assignee must be a user in this organisation.");
  }
  if (!facilityId) return;
  const allowed = await listAssigneesForFacility(db, organizationId, facilityId);
  if (!allowed.some((a) => a.id === assigneeId)) {
    throw new Error("That person does not have access to this facility — pick someone who does.");
  }
}
