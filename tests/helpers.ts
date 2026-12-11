// DB test helpers — every DB test uses TEST_DATABASE_URL (healthos_test)
// and its own throwaway organisation, so tests never touch each other
// or the dev database.
import { PrismaClient } from "@prisma/client";
import type { SessionContext } from "../src/lib/auth";

export function testDb(): PrismaClient {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set — run tests with the repo .env loaded.");
  process.env.DATABASE_URL = url;
  return new PrismaClient({ datasources: { db: { url } } });
}

let n = 0;
export function uniq(prefix: string): string {
  n += 1;
  return `${prefix}-${Date.now()}-${n}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function makeOrg(db: PrismaClient, name?: string) {
  const org = await db.organization.create({
    data: { name: name ?? uniq("Test Org"), kind: "mixed", province: "ON" },
  });
  return org;
}

export async function makeUser(
  db: PrismaClient,
  orgId: string,
  opts: { email?: string; name?: string; role?: string } = {},
) {
  const { hashPassword } = await import("../src/lib/auth");
  const email = opts.email ?? `${uniq("user")}@test.demo`;
  const user = await db.user.create({
    data: {
      organizationId: orgId,
      name: opts.name ?? "Test User",
      email,
      passwordHash: hashPassword("test-password-2026"),
      status: "active",
    },
  });
  if (opts.role) {
    let role = await db.role.findFirst({ where: { organizationId: orgId, name: opts.role } });
    if (!role) {
      role = await db.role.create({ data: { organizationId: orgId, name: opts.role, builtIn: false } });
    }
    await db.userRole.create({ data: { userId: user.id, roleId: role.id } });
  }
  return user;
}

/** SessionContext-shaped object for service calls (bypasses cookie auth). */
export function ctxFor(user: { id: string; organizationId: string; email: string; name: string; mfaEnabled: boolean }, roles: string[]): SessionContext {
  return {
    user: { ...user, status: "active", passwordHash: "", registrationRequest: null, mfaSecret: null, createdAt: new Date(), updatedAt: new Date(), roles },
    mfaPending: false,
  };
}
