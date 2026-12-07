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
    expect(first).toMatch(/Seed reconciles: 1 org · 2 facilities · 4 locations · 4 departments · 6 users · 6 roles \(115 permissions\) · 5 tasks \(10 history events\) · 4 notifications · 2 workflow templates · 4 communication events · 3 documents \(6 AI jobs\) · 1 workflow instance · audit chain OK/);
    const second = runSeed();
    expect(second).toMatch(/Seed reconciles:/);
    expect(second).toMatch(/audit chain OK/);
    expect(second).not.toMatch(/FAILED/);
  });

  // Fix round (Dec 7): the seed writes audit events mirroring each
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
