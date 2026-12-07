import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import { writeAuditEvent, verifyAuditChain, computeAuditHash } from "../src/lib/audit";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let actorId: string;

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const user = await makeUser(db, orgId, { email: `${uniq("audit")}@test.demo` });
  actorId = user.id;
});

afterAll(async () => {
  await db.$disconnect();
});

describe("hash-chained audit log", () => {
  it("writes events chained from GENESIS and verifies clean", async () => {
    await writeAuditEvent(db, { organizationId: orgId, actorId, action: "test.one", entityType: "Test", entityId: null });
    await writeAuditEvent(db, { organizationId: orgId, actorId, action: "test.two", entityType: "Test", entityId: null, after: { n: 2 } });
    const rows = await db.auditEvent.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: "asc" } });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0].prevHash).toBe("GENESIS");
    expect(rows[1].prevHash).toBe(rows[0].hash);
    const check = await verifyAuditChain(db, orgId);
    expect(check.ok).toBe(true);
    expect(check.checked).toBe(rows.length);
  });

  it("tampering with a row breaks the chain from that row on", async () => {
    // Write three fresh events, then alter the middle one's contents
    // with the trigger disabled (test-only; the trigger is re-enabled
    // immediately after, and the org is throwaway).
    await writeAuditEvent(db, { organizationId: orgId, actorId, action: "test.tamper-a", entityType: "Test" });
    await writeAuditEvent(db, { organizationId: orgId, actorId, action: "test.tamper-b", entityType: "Test" });
    await writeAuditEvent(db, { organizationId: orgId, actorId, action: "test.tamper-c", entityType: "Test" });
    const rows = await db.auditEvent.findMany({
      where: { organizationId: orgId, action: { startsWith: "test.tamper" } },
      orderBy: { createdAt: "asc" },
    });
    expect(rows).toHaveLength(3);
    await db.$executeRaw`ALTER TABLE audit_events DISABLE TRIGGER audit_events_append_only`;
    try {
      await db.$executeRaw`UPDATE audit_events SET action = 'test.tampered' WHERE id = ${rows[1].id}::uuid`;
    } finally {
      await db.$executeRaw`ALTER TABLE audit_events ENABLE TRIGGER audit_events_append_only`;
    }
    const check = await verifyAuditChain(db, orgId);
    expect(check.ok).toBe(false);
    expect(check.brokenAtId).toBe(rows[1].id);
    expect(check.reason).toMatch(/hash mismatch/);
  });

  it("the append-only trigger rejects UPDATE and DELETE while enabled", async () => {
    await writeAuditEvent(db, { organizationId: orgId, actorId, action: "test.guard", entityType: "Test" });
    const row = await db.auditEvent.findFirst({ where: { organizationId: orgId, action: "test.guard" }, orderBy: { createdAt: "desc" } });
    await expect(
      db.$executeRaw`UPDATE audit_events SET action = 'test.nope' WHERE id = ${row!.id}::uuid`,
    ).rejects.toThrow(/append-only/);
    await expect(
      db.$executeRaw`DELETE FROM audit_events WHERE id = ${row!.id}::uuid`,
    ).rejects.toThrow(/append-only/);
    // The row is still there, chain still verifies for the untouched prefix.
    const stillThere = await db.auditEvent.findUnique({ where: { id: row!.id } });
    expect(stillThere?.action).toBe("test.guard");
  });

  it("computeAuditHash is deterministic for the same inputs", () => {
    const at = new Date("2026-12-06T12:00:00.000Z");
    const a = computeAuditHash({ prevHash: "GENESIS", organizationId: "org", actorId: "actor", action: "x", entityType: "T", entityId: null, at, before: null, after: { n: 1 } });
    const b = computeAuditHash({ prevHash: "GENESIS", organizationId: "org", actorId: "actor", action: "x", entityType: "T", entityId: null, at, before: null, after: { n: 1 } });
    expect(a).toBe(b);
    const c = computeAuditHash({ prevHash: "GENESIS", organizationId: "org", actorId: "actor", action: "x", entityType: "T", entityId: null, at, before: null, after: { n: 2 } });
    expect(c).not.toBe(a);
  });

  it("audit-of-audit: a view event is itself an audit event", async () => {
    const before = await db.auditEvent.count({ where: { organizationId: orgId, action: "audit.view" } });
    await writeAuditEvent(db, { organizationId: orgId, actorId, action: "audit.view", entityType: "AuditEvent", after: { rowsShown: 5 } });
    const after = await db.auditEvent.count({ where: { organizationId: orgId, action: "audit.view" } });
    expect(after).toBe(before + 1);
  });
});
