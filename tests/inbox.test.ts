// Inbox aggregation tests — facility scoping and clinic-first order.
// The inbox aggregates existing records; it stores nothing itself.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import { getInboxItems, canViewInbox } from "../src/lib/services/inbox";
import { createTask } from "../src/lib/services/tasks";
import type { PrismaClient } from "@prisma/client";

let db: PrismaClient;
let orgId: string;
let clinicId: string;
let ltcId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let clinicMgrCtx: ReturnType<typeof ctxFor>;
let ltcMgrCtx: ReturnType<typeof ctxFor>;

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const clinic = await db.facility.create({ data: { organizationId: orgId, name: "Inbox Clinic", kind: "clinic" } });
  const ltc = await db.facility.create({ data: { organizationId: orgId, name: "Inbox LTC", kind: "ltc" } });
  clinicId = clinic.id;
  ltcId = ltc.id;
  const admin = await makeUser(db, orgId, { email: `${uniq("iadmin")}@test.demo`, name: "Inbox Admin" });
  const clinicMgr = await makeUser(db, orgId, { email: `${uniq("icmgr")}@test.demo`, name: "Clinic Manager" });
  const ltcMgr = await makeUser(db, orgId, { email: `${uniq("ilmgr")}@test.demo`, name: "LTC Manager" });
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: clinicMgr.id, facilityId: clinic.id } });
  await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: ltcMgr.id, facilityId: ltc.id } });
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  clinicMgrCtx = ctxFor(clinicMgr, ["Facility Manager"]);
  ltcMgrCtx = ctxFor(ltcMgr, ["Facility Manager"]);

  await db.communicationEvent.create({
    data: { organizationId: orgId, facilityId: clinic.id, kind: "call", direction: "inbound", subject: "Clinic call", summary: "Clinic call summary." },
  });
  await db.communicationEvent.create({
    data: { organizationId: orgId, facilityId: ltc.id, kind: "message", direction: "inbound", subject: "LTC message", summary: "LTC message summary." },
  });
  await createTask(db, adminCtx, { title: "Clinic inbox task", facilityId: clinic.id });
  await createTask(db, adminCtx, { title: "LTC inbox task", facilityId: ltc.id });
  const doc = await db.document.create({
    data: { organizationId: orgId, facilityId: clinic.id, title: "Clinic doc waiting", status: "received", createdById: admin.id },
  });
  await db.aiProcessingJob.create({
    data: { organizationId: orgId, facilityId: clinic.id, documentId: doc.id, kind: "classification", status: "needs-review", modelId: "healthos-local-doc-1", provider: "local" },
  });
});

afterAll(async () => {
  await db.$disconnect();
});

describe("unified inbox", () => {
  it("aggregates communications, tasks, documents and AI jobs", async () => {
    const items = await getInboxItems(db, adminCtx, { module: "all" });
    const kinds = new Set(items.map((i) => i.kind));
    expect(kinds.has("communication")).toBe(true);
    expect(kinds.has("task")).toBe(true);
    expect(kinds.has("document")).toBe(true);
    expect(kinds.has("ai-job")).toBe(true);
    expect(items.some((i) => i.title === "Clinic doc waiting")).toBe(true);
  });

  it("clinic items come before LTC items", async () => {
    const items = await getInboxItems(db, adminCtx, { module: "all" });
    const firstLtc = items.findIndex((i) => i.module === "ltc");
    const lastClinic = items.map((i) => i.module).lastIndexOf("clinic");
    expect(lastClinic).toBeLessThan(firstLtc);
  });

  it("a clinic-only manager sees clinic items, never LTC items", async () => {
    const items = await getInboxItems(db, clinicMgrCtx, { module: "all" });
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.module !== "ltc")).toBe(true);
    expect(items.some((i) => i.title === "Clinic call")).toBe(true);
    expect(items.some((i) => i.title === "LTC message")).toBe(false);
    expect(items.some((i) => i.title === "LTC inbox task")).toBe(false);
  });

  it("a LTC-only manager sees LTC items, never clinic items", async () => {
    const items = await getInboxItems(db, ltcMgrCtx, { module: "all" });
    expect(items.some((i) => i.title === "LTC message")).toBe(true);
    expect(items.some((i) => i.title === "Clinic call")).toBe(false);
  });

  it("the module filter narrows to one module", async () => {
    const items = await getInboxItems(db, adminCtx, { module: "ltc" });
    expect(items.every((i) => i.module === "ltc" || i.module === "shared")).toBe(true);
    expect(items.some((i) => i.title === "LTC message")).toBe(true);
  });

  it("cross-tenant items never leak into the inbox", async () => {
    const otherOrg = await makeOrg(db);
    await db.communicationEvent.create({
      data: { organizationId: otherOrg.id, kind: "call", direction: "inbound", subject: "Foreign call", summary: "Not ours." },
    });
    const items = await getInboxItems(db, adminCtx, { module: "all" });
    expect(items.some((i) => i.title === "Foreign call")).toBe(false);
  });

  it("roles without tasks.read or documents.read cannot view the inbox", () => {
    const nobody = ctxFor({ id: "x", organizationId: orgId, email: "x@test.demo", name: "Nobody", mfaEnabled: false } as never, []);
    expect(canViewInbox(nobody)).toBe(false);
    expect(canViewInbox(adminCtx)).toBe(true);
  });
});
