// Seed integration test — runs the real seeder against the test DB
// twice and asserts the reconcile line both times (idempotent) and the
// audit chain verifies. Slow (bcrypt) — one test, generous timeout.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";

function runSeed(): string {
  const env = { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL };
  return execFileSync("npx", ["tsx", "prisma/seed.ts"], { encoding: "utf8", env, timeout: 60000 });
}

describe("demo tenant seeder", () => {
  it("reconciles on consecutive runs", { timeout: 120000 }, () => {
    const first = runSeed();
    expect(first).toMatch(/Seed reconciles: 1 org · 2 facilities · 4 locations · 4 departments · 7 users · 6 roles \(115 permissions\) · 5 tasks \(10 history events\) · 4 notifications · 2 workflow templates · 4 communication events · 3 documents \(6 AI jobs\) · 1 workflow instance · audit chain OK/);
    const second = runSeed();
    expect(second).toMatch(/Seed reconciles:/);
    expect(second).toMatch(/audit chain OK/);
    expect(second).not.toMatch(/FAILED/);
  });

  // Addition 1 (Dec 7 fix round): the 7th demo user — a second
  // Clinician at Riverside Clinic, UNENROLLED by design so the live
  // upload flow has a sign-inable account with documents.create.
  // The seed upsert sets mfaEnabled false + clears the secret, and
  // the wipe deletes the demo users' sessions + backup codes, so a
  // fresh seed must leave this user with NO MFA rows at all.
  it("seeds an unenrolled second clinician with documents.create", { timeout: 120000 }, async () => {
    runSeed();
    const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
    try {
      const user = await db.user.findUnique({
        where: { email: "clinician2@maple-grove.demo" },
        include: { userRoles: { include: { role: true } } },
      });
      expect(user).not.toBeNull();
      expect(user!.name).toBe("Dr. Arjun Mehta");
      expect(user!.mfaEnabled).toBe(false);
      expect(user!.mfaSecret).toBeNull();
      expect(user!.userRoles.map((ur) => ur.role.name)).toEqual(["Clinician"]);
      const [backupCodes, sessions, access] = await Promise.all([
        db.mfaBackupCode.count({ where: { userId: user!.id } }),
        db.session.count({ where: { userId: user!.id } }),
        db.userFacilityAccess.findMany({ where: { userId: user!.id }, include: { facility: true } }),
      ]);
      expect(backupCodes).toBe(0);
      expect(sessions).toBe(0);
      expect(access.map((a) => a.facility.name)).toEqual(["Riverside Clinic"]);
      // Role-level: Clinician holds documents.create (only) per the
      // matrix — the upload page's role gate must let this user pass.
      const { hasPermission } = await import("../src/lib/permissions");
      const roles = user!.userRoles.map((ur) => ur.role.name);
      expect(hasPermission(roles, "documents", "create")).toBe(true);
      expect(hasPermission(roles, "documents", "update")).toBe(false);
      // All six original users are untouched by the addition.
      const org = await db.organization.findFirst({ where: { name: "Maple Grove Care Group" }, select: { id: true } });
      const total = await db.user.count({ where: { organizationId: org!.id } });
      expect(total).toBe(7);
      const originals = await db.user.findMany({
        where: { email: { in: ["admin@maple-grove.demo", "manager@maple-grove.demo", "clinician@maple-grove.demo", "carestaff@maple-grove.demo", "reception@maple-grove.demo", "auditor@maple-grove.demo"] } },
        select: { email: true, name: true },
      });
      expect(originals).toHaveLength(6);
      expect(Object.fromEntries(originals.map((u) => [u.email, u.name]))).toEqual({
        "admin@maple-grove.demo": "Amara Osei",
        "manager@maple-grove.demo": "Daniel Chen",
        "clinician@maple-grove.demo": "Dr. Priya Nair",
        "carestaff@maple-grove.demo": "Sofia Marino",
        "reception@maple-grove.demo": "Liam Tremblay",
        "auditor@maple-grove.demo": "Grace Adeyemi",
      });
    } finally {
      await db.$disconnect();
    }
  });
  // seeded task's history, so a seeded task's "Audit history" agrees
  // with its "History". The vaccine-fridge task (created + escalated)
  // is the witness: before this fix its audit history was empty.
  it("seeds audit events for seeded task history", { timeout: 120000 }, async () => {
    runSeed();
    const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
    try {
      const events = await db.auditEvent.findMany({
        where: { entityType: "Task", entityId: "10000000-0000-0000-0000-000000000005" },
        orderBy: { createdAt: "asc" },
        select: { action: true },
      });
      const actions = events.map((e) => e.action);
      expect(actions).toContain("task.created");
      expect(actions).toContain("task.escalated");
    } finally {
      await db.$disconnect();
    }
  });
});
