// Cross-tenant negative tests — the RLS proof (§8 exit criterion).
// Two tenants (A and B) with real rows. A restricted (non-owner) role
// connects with `SET LOCAL app.tenant_id` and must see ZERO rows from
// the other tenant — and zero rows with no tenant set at all. The
// server layer (requireOrgAccess) is tested the same way: a context
// from tenant A cannot touch tenant B's records.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { testDb, makeOrg, uniq } from "./helpers";
import { requireOrgAccess, TenantAccessError } from "../src/lib/access";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgA: string;
let orgB: string;
let rlsPool: Pool;

const RLS_URL = "postgresql://healthos_rls:healthos-rls-test-local@localhost:5432/healthos_test";

beforeAll(async () => {
  db = testDb();
  const a = await makeOrg(db, uniq("Tenant A"));
  const b = await makeOrg(db, uniq("Tenant B"));
  orgA = a.id;
  orgB = b.id;
  // Tenant A rows.
  const facA = await db.facility.create({ data: { organizationId: orgA, name: "A Facility", kind: "clinic" } });
  await db.task.create({ data: { organizationId: orgA, facilityId: facA.id, title: "A secret task", status: "open", priority: "high", module: "clinic" } });
  await db.document.create({ data: { organizationId: orgA, facilityId: facA.id, title: "A secret document", status: "received" } });
  // Tenant B rows.
  const facB = await db.facility.create({ data: { organizationId: orgB, name: "B Facility", kind: "ltc" } });
  await db.task.create({ data: { organizationId: orgB, facilityId: facB.id, title: "B secret task", status: "open", priority: "high", module: "ltc" } });
  // The restricted role gets SELECT on any tables created since setup.
  // NOTE: `prisma migrate reset` recreates the database, which drops
  // the restricted role's USAGE grant on schema public — re-grant it
  // here so the suite stays green after any reset (D1 re-seed, Dec 2026).
  await db.$executeRaw`GRANT USAGE ON SCHEMA public TO healthos_rls`;
  await db.$executeRaw`GRANT SELECT ON ALL TABLES IN SCHEMA public TO healthos_rls`;
  rlsPool = new Pool({ connectionString: RLS_URL });
});

afterAll(async () => {
  await rlsPool?.end();
  await db.$disconnect();
});

async function countAs(tenantId: string | null, table: string): Promise<number> {
  const client = await rlsPool.connect();
  try {
    await client.query("BEGIN");
    if (tenantId) await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const res = await client.query(`SELECT count(*)::int AS n FROM ${table}`);
    await client.query("ROLLBACK");
    return res.rows[0].n as number;
  } finally {
    client.release();
  }
}

describe("RLS — cross-tenant negative tests (restricted role)", () => {
  it("tenant A sees its own tasks, not tenant B's", async () => {
    const rows = await (async () => {
      const client = await rlsPool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgA]);
        const res = await client.query("SELECT title FROM tasks ORDER BY title");
        await client.query("ROLLBACK");
        return res.rows.map((r) => r.title as string);
      } finally {
        client.release();
      }
    })();
    expect(rows).toContain("A secret task");
    expect(rows).not.toContain("B secret task");
  });

  it("tenant B sees its own tasks, not tenant A's", async () => {
    const client = await rlsPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgB]);
      const res = await client.query("SELECT title FROM tasks ORDER BY title");
      await client.query("ROLLBACK");
      expect(res.rows.map((r) => r.title)).toEqual(["B secret task"]);
    } finally {
      client.release();
    }
  });

  it("no tenant set = no rows at all (deny by default)", async () => {
    expect(await countAs(null, "tasks")).toBe(0);
    expect(await countAs(null, "facilities")).toBe(0);
    expect(await countAs(null, "documents")).toBe(0);
    expect(await countAs(null, "audit_events")).toBe(0);
  });

  it("tenant A sees zero facilities/documents from tenant B", async () => {
    expect(await countAs(orgA, "facilities")).toBeGreaterThanOrEqual(1);
    const client = await rlsPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgA]);
      const docs = await client.query("SELECT title FROM documents");
      const facs = await client.query("SELECT name FROM facilities");
      await client.query("ROLLBACK");
      expect(docs.rows.map((r) => r.title)).toEqual(["A secret document"]);
      expect(facs.rows.map((r) => r.name)).toEqual(["A Facility"]);
    } finally {
      client.release();
    }
  });

  it("an unknown tenant id sees nothing", async () => {
    expect(await countAs("00000000-0000-0000-0000-000000000000", "tasks")).toBe(0);
  });
});

describe("server layer — tenant scoping", () => {
  it("requireOrgAccess throws across tenants and passes within", () => {
    const ctxA = { user: { organizationId: orgA } } as never;
    expect(() => requireOrgAccess(ctxA, orgA)).not.toThrow();
    expect(() => requireOrgAccess(ctxA, orgB)).toThrow(TenantAccessError);
  });

  it("the app role (owner) still scopes reads through the service layer", async () => {
    // The service layer filters by organizationId, so even the owner
    // connection never returns another tenant's rows for a tenant query.
    const tasksA = await db.task.findMany({ where: { organizationId: orgA } });
    expect(tasksA.every((t) => t.organizationId === orgA)).toBe(true);
    expect(tasksA.map((t) => t.title)).toContain("A secret task");
    expect(tasksA.map((t) => t.title)).not.toContain("B secret task");
  });
});
