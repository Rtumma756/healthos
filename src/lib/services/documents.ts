// HealthOS documents service — Phase 2: upload → parse → file →
// retention. Storage bytes live in the private Supabase `documents`
// bucket (src/lib/storage.ts) and ONLY there; the database holds
// metadata + versions (sha256, byteSize, mimeType, storagePath).
// Text extraction: .txt/.md fully; PDF via pdf-parse (free, pure JS)
// when it works — otherwise the job records "text extraction
// unavailable for this file in the demo" and the bytes + metadata flow
// still works. Retention: retentionUntil = uploadedAt +
// Organization.dataRetentionDays, shown on the detail page; a
// retention filter flags past-retention documents for review —
// NEVER auto-delete.
//
// AI processing runs here, through the LOCAL engine only
// (src/lib/ai/local-engine.ts): classification + extraction jobs with
// confidence; below 0.70 the job/result is needs-review, the document
// is NOT filed, and the uploader is notified. Nothing auto-files.
import { createHash } from "node:crypto";
import { withTransactionRetry } from "../db";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { SessionContext } from "../auth";
import { hasPermission, PermissionDeniedError } from "../permissions";
import { requireFacilityAccess, requireOrgAccess } from "../access";
import { writeAuditEvent } from "../audit";
import { LOCAL_ENGINE, REVIEW_THRESHOLD, classifyDocumentText, extractFields, type ExtractedField } from "../ai/local-engine";
import { autoAdvanceForDocument, autoStartReferralWorkflow } from "./workflows";
import { createNotification, notifyManagers } from "./notifications";

type Db = PrismaClient | Prisma.TransactionClient;

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB per file (OneDocket bar)
export const TEXT_MIME_TYPES = ["text/plain", "text/markdown", "text/x-markdown"];

export function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Extract readable text from uploaded bytes. Returns the text plus a
 *  note when extraction is unavailable (PDF unreadable / other type). */
export async function extractTextFromUpload(
  bytes: Buffer,
  mimeType: string,
  fileName: string,
): Promise<{ text: string | null; note: string | null }> {
  const lowerName = fileName.toLowerCase();
  if (mimeType.startsWith("text/") || lowerName.endsWith(".txt") || lowerName.endsWith(".md")) {
    return { text: bytes.toString("utf8"), note: null };
  }
  if (mimeType === "application/pdf" || lowerName.endsWith(".pdf")) {
    try {
      const pdfParse = (await import("pdf-parse")).default as (b: Buffer) => Promise<{ text: string }>;
      const data = await pdfParse(bytes);
      const text = (data.text || "").trim();
      if (!text) return { text: null, note: "Text extraction unavailable for this file in the demo — the PDF has no readable text layer." };
      return { text, note: null };
    } catch {
      return { text: null, note: "Text extraction unavailable for this file in the demo — the PDF could not be read." };
    }
  }
  return { text: null, note: "Text extraction unavailable for this file in the demo — only .txt, .md and readable PDF files are read." };
}

function need(ctx: SessionContext, action: string): void {
  if (!hasPermission(ctx.user.roles, "documents", action)) {
    throw new PermissionDeniedError(`documents.${action}`);
  }
}

/** Org + facility check for a document the caller is about to touch.
 *  `db` may be a transaction client (processDocument runs in one). */
async function checkDocAccess(
  db: Db,
  ctx: SessionContext,
  doc: { organizationId: string; facilityId: string | null },
): Promise<void> {
  requireOrgAccess(ctx, doc.organizationId);
  if (ctx.user.roles.includes("Organization Admin")) return;
  const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
  requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), doc.facilityId);
}

export interface CreateDocumentInput {
  id?: string; // pre-allocated when bytes are stored before the row (upload flow)
  title: string;
  facilityId?: string | null;
  source?: string;
  fileName: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
  storagePath: string | null;
}

/** Create the Document + DocumentVersion rows (metadata only — the
 *  caller already stored the bytes, or storage is unavailable and
 *  storagePath is null). Retention is set from the org default. */
export async function createDocumentRecordInTx(
  tx: Prisma.TransactionClient,
  ctx: SessionContext,
  input: CreateDocumentInput,
): Promise<{ id: string }> {
  need(ctx, "create");
  if (!input.title.trim()) throw new Error("Give the document a title.");
  if (input.byteSize > MAX_FILE_BYTES) throw new Error("That file is over the 10 MB limit.");
  const org = await tx.organization.findUnique({ where: { id: ctx.user.organizationId } });
  if (!org) throw new Error("Organisation not found.");
  if (input.facilityId) {
    const facility = await tx.facility.findUnique({ where: { id: input.facilityId } });
    if (!facility) throw new Error("Facility not found.");
    requireOrgAccess(ctx, facility.organizationId);
    const allowed = await tx.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
    requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), input.facilityId);
  }
  const retentionUntil = new Date(Date.now() + org.dataRetentionDays * 24 * 60 * 60 * 1000);
  const created = await tx.document.create({
    data: {
      ...(input.id ? { id: input.id } : {}),
      organizationId: ctx.user.organizationId,
      facilityId: input.facilityId ?? null,
      title: input.title.trim(),
      status: "received",
      source: input.source ?? "upload",
      retentionUntil,
      createdById: ctx.user.id,
      provenance: { fileName: input.fileName, uploadedAt: new Date().toISOString() } as Prisma.InputJsonValue,
    },
  });
  await tx.documentVersion.create({
    data: {
      documentId: created.id,
      versionNo: 1,
      sha256: input.sha256,
      byteSize: input.byteSize,
      mimeType: input.mimeType,
      storagePath: input.storagePath,
      createdById: ctx.user.id,
    },
  });
  await writeAuditEvent(tx, {
    organizationId: ctx.user.organizationId,
    facilityId: input.facilityId ?? null,
    actorId: ctx.user.id,
    action: "document.create",
    entityType: "Document",
    entityId: created.id,
    after: { title: created.title, byteSize: input.byteSize, mimeType: input.mimeType },
  });
  return { id: created.id };
}

/** Create the Document + DocumentVersion rows (metadata only — the
 *  caller already stored the bytes, or storage is unavailable and
 *  storagePath is null). Retention is set from the org default. */
export async function createDocumentRecord(
  db: PrismaClient,
  ctx: SessionContext,
  input: CreateDocumentInput,
): Promise<{ id: string }> {
  return withTransactionRetry(db, (tx) => createDocumentRecordInTx(tx, ctx, input));
}

export interface ProcessOutcome {
  classification: string;
  classificationConfidence: number;
  extractionConfidence: number;
  needsReview: boolean;
  workflowInstanceId: string | null;
}

/** Run the local classification + extraction jobs for a document and
 *  store jobs + results. `text` is the extracted text (null when
 *  extraction was unavailable — both jobs then fail honestly with the
 *  note recorded). Runs inside the caller's transaction. */
export async function processDocument(
  tx: Prisma.TransactionClient,
  ctx: SessionContext,
  documentId: string,
  text: string | null,
  extractionNote: string | null,
): Promise<ProcessOutcome> {
  const doc = await tx.document.findUnique({ where: { id: documentId } });
  if (!doc) throw new Error("Document not found.");
  await checkDocAccess(tx, ctx, doc);

  const classification = text ? classifyDocumentText(text) : { classification: "other" as const, confidence: 0, signals: [] as string[] };
  const extraction = text ? extractFields(text) : { fields: [] as ExtractedField[], confidence: 0, extractedText: "" };

  const classNeedsReview = !text || classification.confidence < REVIEW_THRESHOLD;
  const extractNeedsReview = !text || extraction.confidence < REVIEW_THRESHOLD;
  const needsReview = classNeedsReview || extractNeedsReview;

  const classJob = await tx.aiProcessingJob.create({
    data: {
      organizationId: doc.organizationId,
      facilityId: doc.facilityId,
      documentId: doc.id,
      kind: "classification",
      status: text ? (classNeedsReview ? "needs-review" : "succeeded") : "failed",
      modelId: LOCAL_ENGINE.modelId,
      provider: LOCAL_ENGINE.provider,
      startedAt: new Date(),
      finishedAt: new Date(),
      error: text ? null : (extractionNote ?? "Text extraction unavailable for this file in the demo."),
    },
  });
  await tx.aiProcessingResult.create({
    data: {
      jobId: classJob.id,
      status: text ? (classNeedsReview ? "needs-review" : "extracted") : "failed",
      confidence: classification.confidence,
      output: {
        classification: classification.classification,
        signals: classification.signals,
        provenance: `Local engine ${LOCAL_ENGINE.modelId} — no external AI provider.`,
      } as Prisma.InputJsonValue,
    },
  });

  const extractJob = await tx.aiProcessingJob.create({
    data: {
      organizationId: doc.organizationId,
      facilityId: doc.facilityId,
      documentId: doc.id,
      kind: "extraction",
      status: text ? (extractNeedsReview ? "needs-review" : "succeeded") : "failed",
      modelId: LOCAL_ENGINE.modelId,
      provider: LOCAL_ENGINE.provider,
      startedAt: new Date(),
      finishedAt: new Date(),
      error: text ? null : (extractionNote ?? "Text extraction unavailable for this file in the demo."),
    },
  });
  await tx.aiProcessingResult.create({
    data: {
      jobId: extractJob.id,
      status: text ? (extractNeedsReview ? "needs-review" : "extracted") : "failed",
      confidence: extraction.confidence,
      output: {
        fields: extraction.fields,
        extractedText: extraction.extractedText || null,
        extractionNote: extractionNote ?? null,
        provenance: `Local engine ${LOCAL_ENGINE.modelId} — no external AI provider.`,
      } as unknown as Prisma.InputJsonValue,
    },
  });

  let workflowInstanceId: string | null = null;
  const newStatus = needsReview ? "received" : "extracted";
  await tx.document.update({
    where: { id: doc.id },
    data: {
      classification: !classNeedsReview ? classification.classification : null,
      status: newStatus,
    },
  });
  await writeAuditEvent(tx, {
    organizationId: doc.organizationId,
    facilityId: doc.facilityId,
    actorId: ctx.user.id,
    action: "document.process",
    entityType: "Document",
    entityId: doc.id,
    after: {
      classification: classification.classification,
      classificationConfidence: classification.confidence,
      extractionConfidence: extraction.confidence,
      needsReview,
    },
  });

  if (needsReview) {
    // Human review required: tell the uploader (and the managers).
    if (doc.createdById && doc.createdById !== ctx.user.id) {
      await createNotification(tx, doc.organizationId, ctx.user.id, {
        userId: doc.createdById,
        kind: "action",
        text: "A document needs your review before it can be filed. Open Documents to see it.",
        targetScreen: `/app/documents/${doc.id}`,
        targetEntityId: doc.id,
      });
    }
    await notifyManagers(tx, doc.organizationId, ctx.user.id, doc.facilityId, "A document needs review before it can be filed. Open Documents to see it.", `/app/documents/${doc.id}`, doc.id);
  }

  if (!needsReview && classification.classification === "referral") {
    workflowInstanceId = await autoStartReferralWorkflow(tx, ctx, doc);
    if (workflowInstanceId) await autoAdvanceForDocument(tx, ctx, doc.organizationId, doc.id);
  } else if (!needsReview) {
    await autoAdvanceForDocument(tx, ctx, doc.organizationId, doc.id);
  }
  return {
    classification: classification.classification,
    classificationConfidence: classification.confidence,
    extractionConfidence: extraction.confidence,
    needsReview,
    workflowInstanceId,
  };
}

/** Confirm or correct one extracted field. When every field is
 *  verified the result becomes verified and a needs-review job is
 *  resolved to succeeded. */
export async function reviewAiResult(
  db: PrismaClient,
  ctx: SessionContext,
  resultId: string,
  input: { fieldKey: string; value: string },
): Promise<void> {
  need(ctx, "update");
  const result = await db.aiProcessingResult.findUnique({ where: { id: resultId }, include: { job: true } });
  if (!result) throw new Error("Review item not found.");
  await checkDocAccess(db, ctx, { organizationId: result.job.organizationId, facilityId: result.job.facilityId });
  const output = (result.output ?? {}) as { fields?: ExtractedField[] };
  const fields = output.fields ?? [];
  const field = fields.find((f) => f.key === input.fieldKey);
  if (!field) throw new Error("That field was not extracted from this document.");
  if (!input.value.trim()) throw new Error("Give the field a value before verifying it.");
  const updatedFields = fields.map((f) =>
    f.key === input.fieldKey
      ? { ...f, value: input.value.trim(), correctedValue: input.value.trim() === f.value ? f.correctedValue ?? null : input.value.trim(), verified: true }
      : f,
  );
  const allVerified = updatedFields.length > 0 && updatedFields.every((f) => f.verified);
  await withTransactionRetry(db, async (tx) => {
    await tx.aiProcessingResult.update({
      where: { id: resultId },
      data: {
        status: allVerified ? "verified" : "extracted",
        reviewedById: ctx.user.id,
        reviewedAt: new Date(),
        output: { ...output, fields: updatedFields } as unknown as Prisma.InputJsonValue,
      },
    });
    if (allVerified && result.job.status === "needs-review") {
      await tx.aiProcessingJob.update({ where: { id: result.jobId }, data: { status: "succeeded" } });
    }
    await writeAuditEvent(tx, {
      organizationId: result.job.organizationId,
      facilityId: result.job.facilityId,
      actorId: ctx.user.id,
      action: "ai.review",
      entityType: "AiProcessingResult",
      entityId: resultId,
      after: { field: input.fieldKey, value: input.value.trim(), allVerified },
    });
    // A resolved review may let a linked workflow move on.
    if (result.job.documentId) await autoAdvanceForDocument(tx, ctx, result.job.organizationId, result.job.documentId);
  });
}

/** Confirm the document after review: all extraction fields verified
 *  (or none extracted) and no needs-review job outstanding. */
export async function confirmDocument(db: PrismaClient, ctx: SessionContext, documentId: string): Promise<void> {
  need(ctx, "update");
  const doc = await db.document.findUnique({
    where: { id: documentId },
    include: { aiJobs: { include: { results: true } } },
  });
  if (!doc) throw new Error("Document not found.");
  await checkDocAccess(db, ctx, doc);
  if (doc.status === "verified" || doc.status === "filed") throw new Error("This document is already confirmed.");
  const needsReviewJobs = doc.aiJobs.filter((j) => j.status === "needs-review");
  // A needs-review job is resolved by human confirmation when there is
  // nothing left to verify: either its extracted fields are all
  // verified, or it extracted no fields at all (e.g. a vague note —
  // the reviewer reads the document itself and confirms it anyway).
  // A job with unverified fields still blocks confirmation.
  const blockingJobs: string[] = [];
  for (const job of needsReviewJobs) {
    const res = job.results[0];
    const jobFields = ((res?.output ?? {}) as { fields?: ExtractedField[] }).fields ?? [];
    if (jobFields.some((f) => !f.verified)) blockingJobs.push(job.id);
  }
  if (blockingJobs.length > 0) throw new Error("This document still needs human review — verify every extracted field first.");
  const extraction = doc.aiJobs.find((j) => j.kind === "extraction");
  const result = extraction?.results[0];
  const fields = ((result?.output ?? {}) as { fields?: ExtractedField[] }).fields ?? [];
  const unverified = fields.filter((f) => !f.verified);
  if (unverified.length > 0) throw new Error(`Verify every extracted field first — ${unverified.length} still unverified.`);
  await withTransactionRetry(db, async (tx) => {
    for (const job of needsReviewJobs) {
      await tx.aiProcessingJob.update({ where: { id: job.id }, data: { status: "succeeded" } });
    }
    await tx.document.update({ where: { id: documentId }, data: { status: "verified" } });
    await writeAuditEvent(tx, {
      organizationId: doc.organizationId,
      facilityId: doc.facilityId,
      actorId: ctx.user.id,
      action: "document.verify",
      entityType: "Document",
      entityId: documentId,
      before: { status: doc.status },
      after: { status: "verified" },
    });
    await autoAdvanceForDocument(tx, ctx, doc.organizationId, documentId);
  });
}

/** File a verified document. */
export async function fileDocument(db: PrismaClient, ctx: SessionContext, documentId: string): Promise<void> {
  need(ctx, "update");
  const doc = await db.document.findUnique({ where: { id: documentId } });
  if (!doc) throw new Error("Document not found.");
  await checkDocAccess(db, ctx, doc);
  if (doc.status !== "verified") throw new Error("Only a verified document can be filed — confirm it first.");
  await withTransactionRetry(db, async (tx) => {
    await tx.document.update({ where: { id: documentId }, data: { status: "filed" } });
    await writeAuditEvent(tx, {
      organizationId: doc.organizationId,
      facilityId: doc.facilityId,
      actorId: ctx.user.id,
      action: "document.file",
      entityType: "Document",
      entityId: documentId,
      before: { status: "verified" },
      after: { status: "filed" },
    });
  });
}
