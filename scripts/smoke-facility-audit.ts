// Smoke step: create a facility through the real service layer (the QA
// D1 repro path — after: { name, kind } round-trips through JSONB, which
// reorders the keys) and verify the audit hash chain afterwards.
// Run while the production server is up, before smoke.mjs checks
// /app/audit shows "Verified". Uses DATABASE_URL (the dev DB).
// Run: npx tsx scripts/smoke-facility-audit.ts
import { PrismaClient } from "@prisma/client";
import { createFacility } from "../src/lib/services/orgs";
import { verifyAuditChain } from "../src/lib/audit";
import type { SessionContext } from "../src/lib/auth";

async function main(): Promise<void> {
  const db = new PrismaClient();
  try {
    const admin = await db.user.findUnique({ where: { email: "admin@maple-grove.demo" } });
    if (!admin) throw new Error("seed admin user not found — seed the dev DB first (npm run db:seed)");
    const ctx: SessionContext = {
      user: { ...admin, roles: ["Organization Admin"] },
      mfaPending: false,
    };
    const { id } = await createFacility(db, ctx, {
      name: `Smoke Test Clinic ${new Date().toISOString().slice(0, 19)}`,
      kind: "clinic",
    });
    const check = await verifyAuditChain(db, admin.organizationId);
    console.log(
      `facility ${id} created; audit chain ${check.ok ? `OK (${check.checked} events)` : `BROKEN at ${check.brokenAtId}: ${check.reason}`}`,
    );
    if (!check.ok) process.exit(1);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
