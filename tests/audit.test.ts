import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import { writeAuditEvent, verifyAuditChain, computeAuditHash, canonicalJson } from "../src/lib/audit";
import { createFacility } from "../src/lib/services/orgs";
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

  it("canonicalJson is key-order-insensitive (JSONB round-trip safe)", () => {
    // Postgres JSONB normalises object key order on read-back, so the
    // hash must not depend on insertion order (QA D1).
    expect(canonicalJson({ name: "Riverside", kind: "clinic" })).toBe(
      canonicalJson({ kind: "clinic", name: "Riverside" }),
    );
    expect(canonicalJson({ b: { d: 4, c: 3 }, a: [2, 1] })).toBe(
      canonicalJson({ a: [2, 1], b: { c: 3, d: 4 } }),
    );
    // Order-preserving payloads hash exactly as the old plain
    // JSON.stringify function did, so pre-fix rows keep verifying.
    expect(canonicalJson({ org: "Maple Grove Care Group", users: 6 })).toBe(
      JSON.stringify({ org: "Maple Grove Care Group", users: 6 }),
    );
    expect(canonicalJson({ name: "Riverside", kind: "clinic" })).toBe(
      JSON.stringify({ kind: "clinic", name: "Riverside" }),
    );
    const at = new Date("2026-12-06T12:00:00.000Z");
    const base = { prevHash: "GENESIS", organizationId: "org", actorId: "actor", action: "x", entityType: "T", entityId: null, at, before: null };
    expect(computeAuditHash({ ...base, after: { name: "Riverside", kind: "clinic" } })).toBe(
      computeAuditHash({ ...base, after: { kind: "clinic", name: "Riverside" } }),
    );
  });

  it("chain verifies after a facility create (multi-key after payload, JSONB-reordered)", async () => {
    // QA D1 repro: createFacility writes after: { name, kind }; JSONB
    // reads it back reordered ({ kind, name }) and the old plain
    // JSON.stringify canonicalisation made verifyAuditChain() report
    // BROKEN on an untampered row. Fresh org so the tamper test below
    // (which deliberately breaks this file's shared org chain) cannot
    // affect this test regardless of run order.
    const org = await makeOrg(db);
    const admin = await makeUser(db, org.id, { email: `${uniq("audit-admin")}@test.demo` });
    const ctx = ctxFor(admin, ["Organization Admin"]);
    const { id } = await createFacility(db, ctx, { name: "QA Regression Clinic", kind: "clinic" });
    expect(id).toBeTruthy();
    const row = await db.auditEvent.findFirst({ where: { organizationId: org.id, action: "facility.create" } });
    expect(row).not.toBeNull();
    // The stored hash must match a recompute over the READ-BACK payload
    // (key order as JSONB returned it), not just the insertion order.
    const check = await verifyAuditChain(db, org.id);
    expect(check.ok).toBe(true);
    expect(check.checked).toBeGreaterThanOrEqual(1);
  });

  it("service layer rejects a whitespace-only facility name (QA D4)", async () => {
    const org = await makeOrg(db);
    const admin = await makeUser(db, org.id, { email: `${uniq("audit-admin2")}@test.demo` });
    const ctx = ctxFor(admin, ["Organization Admin"]);
    await expect(createFacility(db, ctx, { name: "   ", kind: "clinic" })).rejects.toThrow(/name/);
    expect(await db.facility.count({ where: { organizationId: org.id } })).toBe(0);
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
