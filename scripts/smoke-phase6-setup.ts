// HealthOS Phase 6 smoke setup — insert the synthetic probe referral
// letter through the REAL service path, so the smoke probe's referral
// close check actually exercises the workflow gate.
//
// Run (once, after a fresh seed, before the smoke probe):
//   npx tsx scripts/smoke-phase6-setup.ts
//   DEMO_PASSWORD=<demo password> node scripts/smoke-phase6.mjs
// Uses DATABASE_URL from the environment, or the worktree .env.
//
// D-2 fix: the probe letter used to be inserted by hand (SQL), which
// bypassed the workflow auto-start — the referral then had no linked
// running "Referral intake" instance, completeReferral skipped the
// workflow gate entirely, and the probe's referral-close check passed
// vacuously. This script drives the letter through processDocument +
// verify-every-field (reviewAiResult, the human-review step) +
// confirmDocument — mirroring prisma/seed.ts — so the instance is
// auto-started, advances to `reviewed` on confirm (D-1), and is
// linked when the probe creates the referral from it. Run it once
// per freshly seeded dev DB: it refuses when a referral already
// exists for the probe letter (re-seed first).
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import {
  confirmDocument,
  createDocumentRecord,
  processDocument,
  reviewAiResult,
  sha256Hex,
} from "../src/lib/services/documents";
import { autoAdvanceForDocument, autoStartReferralWorkflow } from "../src/lib/services/workflows";
import type { SessionContext } from "../src/lib/auth";
import type { ExtractedField } from "../src/lib/ai/local-engine";

const PROBE_DOC_ID = process.env.PROBE_DOC_ID || "a0000000-0000-0000-0000-000000000001";
const PROBE_TITLE = "Referral letter — probe";
// Mirrors the seeded cardiology letter (same signals, so the local
// engine classifies it cleanly as a referral); distinct patient and
// specialist so it can never collide with a seeded referral.
const PROBE_TEXT = [
  "Referral letter — Dermatology",
  "Patient: Phase 6 Probe Patient",
  "Referred to: Dr. Probe — Dermatology",
  "Reason: skin rash, please see within 2 weeks.",
  "Referring physician: Dr. A. Chen",
  "Date: Dec 6, 2026",
  "Reference: REF-PROBE",
].join("\n");

function loadEnvIfNeeded(): void {
  if (process.env.DATABASE_URL) return;
  const envPath = join(dirname(fileURLToPath(import.meta.url)), "..", ".env");
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z_]+)=(.*)$/);
    if (!m) continue;
    const value = m[2].trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
    if (!(m[1] in process.env)) process.env[m[1]] = value;
  }
}

async function findRunningInstance(db: PrismaClient, organizationId: string) {
  const instances = await db.workflowInstance.findMany({
    where: { organizationId, status: "running" },
    include: { template: true },
  });
  return (
    instances.find(
      (i) => i.template.name === "Referral intake" && (i.context as { documentId?: string } | null)?.documentId === PROBE_DOC_ID,
    ) ?? null
  );
}

async function main(): Promise<void> {
  loadEnvIfNeeded();
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set (env or worktree .env).");
  const db = new PrismaClient();
  try {
    const admin = await db.user.findUnique({ where: { email: "admin@maple-grove.demo" } });
    if (!admin) throw new Error("seed admin user not found — seed the dev DB first (npm run db:seed)");
    const ctx: SessionContext = {
      user: { ...admin, roles: ["Organization Admin"] },
      mfaPending: false,
    };
    const facility = await db.facility.findFirst({
      where: { organizationId: admin.organizationId, name: "Riverside Clinic", kind: "clinic" },
    });
    if (!facility) throw new Error("Riverside Clinic not found — seed the dev DB first (npm run db:seed)");

    const existingReferral = await db.clinicReferral.findUnique({ where: { documentId: PROBE_DOC_ID } });
    if (existingReferral) {
      throw new Error(
        `probe letter already has a referral (${existingReferral.referenceNo}) — re-seed the dev DB before running the smoke probe again`,
      );
    }

    let doc = await db.document.findUnique({ where: { id: PROBE_DOC_ID } });
    if (!doc) {
      const bytes = Buffer.from(PROBE_TEXT, "utf8");
      await createDocumentRecord(db, ctx, {
        id: PROBE_DOC_ID,
        title: PROBE_TITLE,
        facilityId: facility.id,
        fileName: "probe-referral-letter.txt",
        mimeType: "text/plain",
        byteSize: bytes.length,
        sha256: sha256Hex(bytes),
        storagePath: null,
      });
      // Local processing: classification + extraction. A clean
      // referral classification auto-starts the "Referral intake"
      // instance and advances it to `classified`. (createDocumentRecord
      // already writes the version-1 row — do not create another.)
      await db.$transaction((tx) => processDocument(tx, ctx, PROBE_DOC_ID, PROBE_TEXT, null));
      doc = await db.document.findUnique({ where: { id: PROBE_DOC_ID } });
    } else if ((await db.aiProcessingJob.count({ where: { documentId: PROBE_DOC_ID } })) === 0) {
      // Partial earlier run: the letter exists but was never
      // processed — run the local engine over it now.
      await db.$transaction((tx) => processDocument(tx, ctx, PROBE_DOC_ID, PROBE_TEXT, null));
      doc = await db.document.findUnique({ where: { id: PROBE_DOC_ID } });
    }
    if (!doc) throw new Error("probe letter could not be created");
    if (doc.classification !== "referral") {
      throw new Error(`probe letter classified as ${doc.classification ?? "nothing"} — expected referral; fix PROBE_TEXT`);
    }

    // Verify every extracted field through the real review service
    // (the human-review step), then confirm the document.
    if (doc.status !== "verified" && doc.status !== "filed") {
      const extraction = await db.aiProcessingJob.findFirst({
        where: { documentId: PROBE_DOC_ID, kind: "extraction" },
        include: { results: true },
        orderBy: { createdAt: "desc" },
      });
      const result = extraction?.results[0];
      const fields = (((result?.output ?? {}) as { fields?: ExtractedField[] }).fields ?? []);
      for (const field of fields) {
        const value = field.correctedValue ?? field.value ?? "";
        if (!value.trim()) throw new Error(`probe letter field ${field.key} has no value to verify`);
        await reviewAiResult(db, ctx, result!.id, { fieldKey: field.key, value });
      }
      await confirmDocument(db, ctx, PROBE_DOC_ID);
      doc = await db.document.findUnique({ where: { id: PROBE_DOC_ID } });
    }
    if (doc?.status !== "verified" && doc?.status !== "filed") {
      throw new Error(`probe letter is ${doc?.status} after confirm — expected verified`);
    }

    // The gate check: a running "Referral intake" instance must be
    // linked to this letter, at `reviewed` (confirm advanced it there
    // — D-1). Without the instance the close gate never engages.
    // Re-seed case: the seed wipes referrals but never documents, so
    // a previous smoke run can leave this letter verified with its
    // instance completed by the old referral's close. Then no running
    // instance exists — start a fresh one through the real auto-start
    // (the same function processDocument calls) and advance it to
    // `reviewed` via the document events.
    let linked = await findRunningInstance(db, admin.organizationId);
    if (!linked) {
      const finished = await db.workflowInstance.findMany({
        where: { organizationId: admin.organizationId, status: { in: ["completed", "cancelled"] } },
        include: { template: true },
      });
      const staleForDoc = finished.some(
        (i) => i.template.name === "Referral intake" && (i.context as { documentId?: string } | null)?.documentId === PROBE_DOC_ID,
      );
      if (!staleForDoc) throw new Error("no running Referral intake instance for the probe letter — the close gate would not engage");
      await db.$transaction(async (tx) => {
        const fresh = await autoStartReferralWorkflow(tx, ctx, { id: PROBE_DOC_ID, organizationId: admin.organizationId, facilityId: facility.id });
        if (!fresh) throw new Error("could not auto-start a fresh Referral intake instance for the probe letter");
        // received -> classified -> reviewed (the letter is verified,
        // so each advance's condition already holds).
        await autoAdvanceForDocument(tx, ctx, admin.organizationId, PROBE_DOC_ID);
        await autoAdvanceForDocument(tx, ctx, admin.organizationId, PROBE_DOC_ID);
      });
      linked = await findRunningInstance(db, admin.organizationId);
    }
    if (!linked) throw new Error("no running Referral intake instance for the probe letter — the close gate would not engage");
    if (linked.currentStep !== "reviewed") {
      throw new Error(`probe workflow instance is at step ${linked.currentStep ?? "—"} — expected reviewed after confirm (D-1)`);
    }
    console.log(`probe letter ${PROBE_DOC_ID} verified; Referral intake instance ${linked.id} at step reviewed`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(`smoke-phase6-setup: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
