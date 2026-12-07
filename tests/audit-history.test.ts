// Audit-history tests — filters (action, actor, entity type, date
// range) and per-entity history.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import { writeAuditEvent } from "../src/lib/audit";
import { queryAuditEvents, getEntityAuditEvents, auditActors, auditEntityTypes } from "../src/lib/services/audit-history";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let actorId: string;
let docId: string;

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const admin = await makeUser(db, orgId, { email: `${uniq("aadmin")}@test.demo`, name: "Audit Admin" });
  actorId = admin.id;
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  docId = "40000000-0000-0000-0000-000000000001";
  await writeAuditEvent(db, { organizationId: orgId, actorId, action: "document.create", entityType: "Document", entityId: docId, after: { title: "A" } });
  await writeAuditEvent(db, { organizationId: orgId, actorId, action: "document.process", entityType: "Document", entityId: docId, after: { classification: "referral" } });
  await writeAuditEvent(db, { organizationId: orgId, actorId, action: "task.create", entityType: "Task", entityId: "40000000-0000-0000-0000-000000000002", after: { title: "B" } });
  await writeAuditEvent(db, { organizationId: orgId, actorId: null, action: "seed.load", entityType: "Organization", entityId: orgId });
});

afterAll(async () => {
  await db.$disconnect();
});

describe("audit history", () => {
  it("filters by action", async () => {
    const rows = await queryAuditEvents(db, adminCtx, { action: "document.create" });
    expect(rows.length).toBe(1);
    expect(rows[0].entityId).toBe(docId);
  });

  it("filters by actor and by entity type", async () => {
    const byActor = await queryAuditEvents(db, adminCtx, { actorId });
    expect(byActor.length).toBe(3);
    const byType = await queryAuditEvents(db, adminCtx, { entityType: "Task" });
    expect(byType.length).toBe(1);
    expect(byType[0].action).toBe("task.create");
  });

  it("filters by date range", async () => {
    const now = new Date();
    const past = new Date(now.getTime() - 60_000);
    const future = new Date(now.getTime() + 60_000);
    const rows = await queryAuditEvents(db, adminCtx, { from: past, to: future });
    expect(rows.length).toBe(4);
    const none = await queryAuditEvents(db, adminCtx, { from: new Date("2030-01-01"), to: new Date("2030-12-31") });
    expect(none.length).toBe(0);
  });

  it("per-entity history returns only that entity's events, in order", async () => {
    const rows = await getEntityAuditEvents(db, adminCtx, "Document", docId);
    expect(rows.map((r) => r.action)).toEqual(["document.create", "document.process"]);
  });

  it("actor and entity-type lists reflect the org's events", async () => {
    const actors = await auditActors(db, adminCtx);
    expect(actors.map((a) => a.id)).toContain(actorId);
    const types = await auditEntityTypes(db, adminCtx);
    expect(types).toContain("Document");
    expect(types).toContain("Task");
  });
});
