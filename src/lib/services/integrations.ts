// HealthOS integrations service — Phase 5 Track A.
// Two server-side simulators sync through the one adapter interface
// (ARCH §4); the same Layer-C code runs against both. No HTTP call
// leaves the app; no credential exists. Syncs are manual only
// ("Sync now") — there is no background worker in the always-free
// build, so a sync nobody starts does not happen.
//
// Duplicate detection: identity key (connectionId, entityType,
// externalId) + sha256 payload hash, decided by the
// IntegrationSyncRecord ledger. Retry is idempotent: records the
// failed job already applied come back as duplicates, never
// re-applied. Every job/record/outbound step is hash-chained in the
// audit log, in the same transaction as its status change.
import { createHash } from "node:crypto";
import { withTransactionRetry } from "../db";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { SessionContext } from "../auth";
import { canonicalJson, writeAuditEvent } from "../audit";
import { hasPermission, PermissionDeniedError } from "../permissions";
import { facilityIdsFor, requireFacilityAccess, requireOrgAccess } from "../access";
import { notifyManagers, createNotification } from "./notifications";
import { processDocument, sha256Hex } from "./documents";
import { periodRange } from "./referrals";
import { adapterForSystem } from "../integrations/simulators";
import type { FailureKind, SimulatorRecord } from "../integrations/adapter";

type Db = PrismaClient;
type Tx = Prisma.TransactionClient;

export function payloadHashFor(payload: unknown): string {
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

export interface ConnectionConfig {
  failNextSync?: FailureKind;
}

function parseConfig(raw: unknown): ConnectionConfig {
  if (raw && typeof raw === "object") {
    const c = raw as Record<string, unknown>;
    if (c.failNextSync === "timeout" || c.failNextSync === "server-error" || c.failNextSync === "malformed-payload") {
      return { failNextSync: c.failNextSync };
    }
  }
  return {};
}

function needRun(ctx: SessionContext): void {
  // Facility Manager gains integrations.update at facility level in
  // Phase 5 (run / retry / approve). Creating, disabling or deleting
  // a connection stays Org Admin only (checked where it matters).
  if (!hasPermission(ctx.user.roles, "integrations", "update")) {
    throw new PermissionDeniedError("integrations.update", "Only a Facility Manager or Organization Admin can run a sync. Ask one of them.");
  }
}

function needRead(ctx: SessionContext): void {
  if (!hasPermission(ctx.user.roles, "integrations", "read")) {
    throw new PermissionDeniedError("integrations.read");
  }
}

async function loadConnection(db: Db, ctx: SessionContext, connectionId: string) {
  const connection = await db.integrationConnection.findUnique({
    where: { id: connectionId },
    include: { externalSystem: true, facility: true },
  });
  if (!connection) throw new Error("Connection not found.");
  requireOrgAccess(ctx, connection.organizationId);
  const allowed = await facilityIdsFor(db, ctx);
  requireFacilityAccess(ctx, allowed, connection.facilityId);
  return connection;
}

async function connectionCanRun(db: Db, ctx: SessionContext, connection: { facilityId: string | null }): Promise<void> {
  needRun(ctx);
  if (ctx.user.roles.includes("Organization Admin")) return;
  const allowed = await facilityIdsFor(db, ctx);
  requireFacilityAccess(ctx, allowed, connection.facilityId);
}

export interface SyncSummary {
  jobId: string;
  status: string;
  applied: number;
  updated: number;
  duplicates: number;
  failed: number;
  processed: number;
  errorSummary: string | null;
}

async function finishJobInTx(
  tx: Tx,
  ctx: SessionContext,
  job: { id: string; connectionId: string },
  connection: { organizationId: string; facilityId: string | null; externalSystem: { name: string } },
  summary: { applied: number; updated: number; duplicates: number; failed: number; processed: number },
  status: "succeeded" | "failed" | "partial",
  errorSummary: string | null,
  retriedFrom?: string,
): Promise<void> {
  const finishedAt = new Date();
  await tx.integrationSyncJob.update({
    where: { id: job.id },
    data: {
      status,
      finishedAt,
      recordsProcessed: summary.processed,
      recordsFailed: summary.failed,
      errorSummary,
      provenance: {
        sourceSystem: connection.externalSystem.name,
        connectionId: job.connectionId,
        kind: "sync",
        payloadCount: summary.processed,
        duplicateCount: summary.duplicates,
        ...(retriedFrom ? { retriedFrom } : {}),
      } as Prisma.InputJsonValue,
    },
  });
  await tx.integrationConnection.update({
    where: { id: job.connectionId },
    data: { status: status === "succeeded" ? "connected" : "error" },
  });
  const action = status === "succeeded" ? "sync.succeeded" : status === "partial" ? "sync.partial" : "sync.failed";
  await writeAuditEvent(tx, {
    organizationId: connection.organizationId,
    facilityId: connection.facilityId,
    actorId: ctx.user.id,
    action,
    entityType: "IntegrationSyncJob",
    entityId: job.id,
    after: {
      status,
      applied: summary.applied,
      updated: summary.updated,
      duplicates: summary.duplicates,
      failed: summary.failed,
      processed: summary.processed,
      ...(errorSummary ? { errorSummary } : {}),
      ...(retriedFrom ? { retriedFrom } : {}),
    },
  });
  if (status !== "succeeded") {
    await notifyManagers(
      tx,
      connection.organizationId,
      ctx.user.id,
      connection.facilityId,
      "A sync needs attention. Open Integrations to see it.",
      `/app/integrations/${job.connectionId}`,
      job.id,
    );
  }
}

async function applyRecord(
  tx: Tx,
  ctx: SessionContext,
  connection: { id: string; organizationId: string; facilityId: string | null; externalSystem: { name: string } },
  jobId: string,
  record: SimulatorRecord,
  hash: string,
  previousEntityId: string | null,
): Promise<{ outcome: "applied" | "updated"; entityId: string | null; errorDetail?: string }> {
  const orgId = connection.organizationId;
  const facilityId = connection.facilityId;
  const provenance = {
    sourceSystem: connection.externalSystem.name,
    connectionId: connection.id,
    syncJobId: jobId,
    externalId: record.externalId,
    payloadHash: hash,
    syncedAt: new Date().toISOString(),
  } as Prisma.InputJsonValue;
  const isUpdate = previousEntityId !== null;

  if (record.entityType === "patient-reference") {
    const p = record.payload as { name?: string; ageYears?: number };
    const name = typeof p.name === "string" ? p.name : "Unknown";
    if (!facilityId) return { outcome: "applied", entityId: null, errorDetail: "The connection has no facility, so the patient reference was not recorded." };
    const existing = previousEntityId
      ? await tx.clinicPatientReference.findUnique({ where: { id: previousEntityId } })
      : await tx.clinicPatientReference.findFirst({ where: { organizationId: orgId, externalId: record.externalId } });
    if (existing) {
      await tx.clinicPatientReference.update({
        where: { id: existing.id },
        data: { displayName: name, ageYears: p.ageYears ?? null, provenance },
      });
      return { outcome: "updated", entityId: existing.id };
    }
    const created = await tx.clinicPatientReference.create({
      data: { organizationId: orgId, facilityId, displayName: name, ageYears: p.ageYears ?? null, externalId: record.externalId, provenance },
    });
    return { outcome: isUpdate ? "updated" : "applied", entityId: created.id };
  }

  if (record.entityType === "resident-reference") {
    const p = record.payload as { name?: string; room?: string; ageYears?: number };
    const name = typeof p.name === "string" ? p.name : "Unknown";
    if (!facilityId) return { outcome: "applied", entityId: null, errorDetail: "The connection has no facility, so the resident reference was not recorded." };
    const existing = previousEntityId
      ? await tx.ltcResidentReference.findUnique({ where: { id: previousEntityId } })
      : await tx.ltcResidentReference.findFirst({ where: { organizationId: orgId, externalId: record.externalId } });
    if (existing) {
      await tx.ltcResidentReference.update({
        where: { id: existing.id },
        data: { displayName: name, roomLabel: p.room ?? null, ageYears: p.ageYears ?? null, provenance },
      });
      return { outcome: "updated", entityId: existing.id };
    }
    const created = await tx.ltcResidentReference.create({
      data: { organizationId: orgId, facilityId, displayName: name, roomLabel: p.room ?? null, ageYears: p.ageYears ?? null, externalId: record.externalId, provenance },
    });
    return { outcome: isUpdate ? "updated" : "applied", entityId: created.id };
  }

  if (record.entityType === "document") {
    const p = record.payload as { title?: string; text?: string; reference?: string };
    const title = typeof p.title === "string" ? p.title : "Synced document";
    const text = typeof p.text === "string" ? p.text : "";
    if (!facilityId) return { outcome: "applied", entityId: null, errorDetail: "The connection has no facility, so the document was not recorded." };
    // A re-delivered document with the same external id is a duplicate
    // (handled by the caller); a changed payload updates the existing
    // document in place — never a second document for one external id.
    const existing = previousEntityId
      ? await tx.document.findUnique({ where: { id: previousEntityId } })
      : await tx.document.findFirst({ where: { organizationId: orgId, externalId: record.externalId } });
    if (existing) {
      await tx.document.update({
        where: { id: existing.id },
        data: { title, status: "received", classification: null, provenance },
      });
      await tx.documentVersion.create({
        data: { documentId: existing.id, versionNo: (await tx.documentVersion.count({ where: { documentId: existing.id } })) + 1, sha256: sha256Hex(Buffer.from(text, "utf8")), byteSize: Buffer.byteLength(text, "utf8"), mimeType: "text/plain", storagePath: null, createdById: ctx.user.id },
      });
      await processDocument(tx, ctx, existing.id, text, null);
      return { outcome: "updated", entityId: existing.id };
    }
    const org = await tx.organization.findUnique({ where: { id: orgId } });
    const retentionUntil = org ? new Date(Date.now() + org.dataRetentionDays * 24 * 60 * 60 * 1000) : null;
    const created = await tx.document.create({
      data: {
        organizationId: orgId,
        facilityId,
        title,
        status: "received",
        source: "integration",
        retentionUntil,
        externalId: record.externalId,
        provenance,
        createdById: ctx.user.id,
      },
    });
    await tx.documentVersion.create({
      data: { documentId: created.id, versionNo: 1, sha256: sha256Hex(Buffer.from(text, "utf8")), byteSize: Buffer.byteLength(text, "utf8"), mimeType: "text/plain", storagePath: null, createdById: ctx.user.id },
    });
    await writeAuditEvent(tx, {
      organizationId: orgId,
      facilityId,
      actorId: ctx.user.id,
      action: "document.create",
      entityType: "Document",
      entityId: created.id,
      after: { title, source: "integration", externalId: record.externalId },
    });
    // The unchanged Phase 2 pipeline: local classification +
    // extraction → human review → verified → Phase 3 referral record.
    await processDocument(tx, ctx, created.id, text, null);
    return { outcome: isUpdate ? "updated" : "applied", entityId: created.id };
  }

  if (record.entityType === "appointment-reference") {
    const p = record.payload as { referenceNo?: string; specialist?: string; scheduledAt?: string; location?: string; status?: string };
    const referral = p.referenceNo
      ? await tx.clinicReferral.findFirst({ where: { organizationId: orgId, referenceNo: p.referenceNo } })
      : null;
    if (!referral) {
      return { outcome: "applied", entityId: null, errorDetail: `No referral with reference ${p.referenceNo ?? "—"} exists yet — the appointment was not recorded.` };
    }
    const scheduledAt = p.scheduledAt ? new Date(p.scheduledAt) : null;
    if (!scheduledAt || Number.isNaN(scheduledAt.getTime())) {
      return { outcome: "applied", entityId: null, errorDetail: "The appointment had no readable scheduled time — it was not recorded." };
    }
    const existing = await tx.clinicAppointmentReference.findFirst({
      where: { organizationId: orgId, referralId: referral.id, scheduledAt },
    });
    if (existing) {
      await tx.clinicAppointmentReference.update({
        where: { id: existing.id },
        data: { specialistName: p.specialist ?? existing.specialistName, location: p.location ?? existing.location, status: p.status ?? existing.status },
      });
      return { outcome: "updated", entityId: existing.id };
    }
    const created = await tx.clinicAppointmentReference.create({
      data: { organizationId: orgId, referralId: referral.id, specialistName: p.specialist ?? "Specialist", scheduledAt, location: p.location ?? null, status: p.status ?? "booked", createdById: ctx.user.id },
    });
    return { outcome: isUpdate ? "updated" : "applied", entityId: created.id };
  }

  if (record.entityType === "task") {
    const p = record.payload as { title?: string; priority?: string; module?: string; dueDate?: string };
    if (!facilityId) return { outcome: "applied", entityId: null, errorDetail: "The connection has no facility, so the carried-over task was not recorded." };
    const existing = await tx.task.findFirst({ where: { organizationId: orgId, externalId: record.externalId } });
    const dueAt = p.dueDate ? new Date(`${p.dueDate}T00:00:00.000Z`) : null;
    if (existing) {
      await tx.task.update({ where: { id: existing.id }, data: { title: p.title ?? existing.title, priority: p.priority ?? existing.priority } });
      return { outcome: "updated", entityId: existing.id };
    }
    const created = await tx.task.create({
      data: {
        organizationId: orgId,
        facilityId,
        title: p.title ?? "Carried-over task (simulated LTC system)",
        priority: p.priority ?? "medium",
        module: p.module ?? "ltc",
        dueAt: dueAt && !Number.isNaN(dueAt.getTime()) ? dueAt : null,
        createdById: ctx.user.id,
        relatedEntityType: "sync-job",
        relatedEntityId: jobId,
        externalId: record.externalId,
        provenance,
      },
    });
    await tx.taskEvent.create({ data: { taskId: created.id, organizationId: orgId, actorId: ctx.user.id, type: "created", detail: null } });
    await writeAuditEvent(tx, {
      organizationId: orgId,
      facilityId,
      actorId: ctx.user.id,
      action: "task.create",
      entityType: "Task",
      entityId: created.id,
      after: { title: created.title, priority: created.priority },
    });
    return { outcome: isUpdate ? "updated" : "applied", entityId: created.id };
  }

  // handover-summary records arrive as documents in the live sync;
  // the ledger type exists for the seeded partial-job demo.
  return { outcome: "applied", entityId: null, errorDetail: `Record type ${record.entityType} is not handled by the sync service.` };
}

/** Run a sync for a connection. Manual only — called from "Sync now"
 *  or from a retry. Returns the job summary. */
export async function runSync(
  db: Db,
  ctx: SessionContext,
  connectionId: string,
  kind: "full" | "incremental",
  opts: { retriedFrom?: string } = {},
): Promise<SyncSummary> {
  const connection = await loadConnection(db, ctx, connectionId);
  await connectionCanRun(db, ctx, connection);
  if (connection.status === "disabled") {
    throw new Error("This connection is disabled. An Organization Admin can enable it before syncing.");
  }
  const adapter = adapterForSystem(connection.externalSystem.name);
  if (!adapter) throw new Error(`No simulator is wired for ${connection.externalSystem.name}.`);
  const armed = parseConfig(connection.config).failNextSync ?? null;

  // Timeout / server-error: the simulator never answers — no record
  // is changed. (The failure outcome is what is simulated; the job
  // does not literally wait 10 seconds.)
  if (armed === "timeout" || armed === "server-error") {
    const errorSummary =
      armed === "timeout"
        ? `${connection.externalSystem.name} did not answer in 10 seconds — no records were changed`
        : `${connection.externalSystem.name} returned an error (500) — no records were changed`;
    const job = await withTransactionRetry(db, async (tx) => {
      const created = await tx.integrationSyncJob.create({
        data: {
          organizationId: ctx.user.organizationId,
          connectionId: connection.id,
          kind,
          status: "running",
          startedAt: new Date(),
          provenance: { sourceSystem: connection.externalSystem.name, connectionId: connection.id, kind, ...(opts.retriedFrom ? { retriedFrom: opts.retriedFrom } : {}) } as Prisma.InputJsonValue,
        },
      });
      // One-shot: the armed failure is consumed by this sync.
      await tx.integrationConnection.update({ where: { id: connection.id }, data: { config: {} as Prisma.InputJsonValue } });
      await finishJobInTx(
        tx,
        ctx,
        created,
        connection,
        { applied: 0, updated: 0, duplicates: 0, failed: 0, processed: 0 },
        "failed",
        errorSummary,
        opts.retriedFrom,
      );
      if (opts.retriedFrom) {
        await writeAuditEvent(tx, {
          organizationId: ctx.user.organizationId,
          facilityId: connection.facilityId,
          actorId: ctx.user.id,
          action: "sync.retried",
          entityType: "IntegrationSyncJob",
          entityId: created.id,
          after: { retriedFrom: opts.retriedFrom, status: "failed" },
        });
      }
      return created;
    });
    return { jobId: job.id, status: "failed", applied: 0, updated: 0, duplicates: 0, failed: 0, processed: 0, errorSummary };
  }

  const page = await adapter.readData(kind);
  const malformedId = armed === "malformed-payload" ? page.malformedExternalId : null;

  const summary = await withTransactionRetry(db, async (tx) => {
    const job = await tx.integrationSyncJob.create({
      data: {
        organizationId: ctx.user.organizationId,
        connectionId: connection.id,
        kind,
        status: "running",
        startedAt: new Date(),
        provenance: { sourceSystem: connection.externalSystem.name, connectionId: connection.id, kind, ...(opts.retriedFrom ? { retriedFrom: opts.retriedFrom } : {}) } as Prisma.InputJsonValue,
      },
    });
    // One-shot: the armed failure is consumed by this sync.
    if (armed) {
      await tx.integrationConnection.update({ where: { id: connection.id }, data: { config: {} as Prisma.InputJsonValue } });
    }
    let applied = 0;
    let updated = 0;
    let duplicates = 0;
    let failed = 0;
    for (const record of page.records) {
      const hash = payloadHashFor(record.payload);
      const previous = await tx.integrationSyncRecord.findFirst({
        where: { connectionId: connection.id, entityType: record.entityType, externalId: record.externalId },
        orderBy: { syncedAt: "desc" },
      });
      if (record.externalId === malformedId) {
        failed += 1;
        await tx.integrationSyncRecord.create({
          data: {
            organizationId: ctx.user.organizationId,
            connectionId: connection.id,
            syncJobId: job.id,
            entityType: record.entityType,
            entityId: previous?.entityId ?? null,
            externalId: record.externalId,
            payloadHash: hash,
            outcome: "failed",
            errorDetail: "The record could not be read — it was not in the expected format. No change was made for it.",
          },
        });
        continue;
      }
      // A previous row with the same hash is a duplicate — but only
      // when it actually landed. A failed row was never applied, so
      // a retry must re-apply that record instead of calling it a
      // duplicate (spec scenario F3).
      if (previous && previous.outcome !== "failed" && previous.payloadHash === hash) {
        duplicates += 1;
        await tx.integrationSyncRecord.create({
          data: {
            organizationId: ctx.user.organizationId,
            connectionId: connection.id,
            syncJobId: job.id,
            entityType: record.entityType,
            entityId: previous.entityId,
            externalId: record.externalId,
            payloadHash: hash,
            outcome: "duplicate",
          },
        });
        continue;
      }
      const result = await applyRecord(tx, ctx, connection, job.id, record, hash, previous?.entityId ?? null);
      if (result.errorDetail) {
        failed += 1;
        await tx.integrationSyncRecord.create({
          data: {
            organizationId: ctx.user.organizationId,
            connectionId: connection.id,
            syncJobId: job.id,
            entityType: record.entityType,
            entityId: result.entityId,
            externalId: record.externalId,
            payloadHash: hash,
            outcome: "failed",
            errorDetail: result.errorDetail,
          },
        });
        continue;
      }
      if (result.outcome === "updated") updated += 1;
      else applied += 1;
      await tx.integrationSyncRecord.create({
        data: {
          organizationId: ctx.user.organizationId,
          connectionId: connection.id,
          syncJobId: job.id,
          entityType: record.entityType,
          entityId: result.entityId,
          externalId: record.externalId,
          payloadHash: hash,
          outcome: result.outcome,
        },
      });
    }
    const counts = { applied, updated, duplicates, failed, processed: page.records.length };
    const status = failed === 0 ? "succeeded" : "partial";
    await finishJobInTx(tx, ctx, job, connection, counts, status, failed > 0 ? `${failed} of ${page.records.length} records could not be applied — the rest were applied.` : null, opts.retriedFrom);
    if (opts.retriedFrom) {
      await writeAuditEvent(tx, {
        organizationId: ctx.user.organizationId,
        facilityId: connection.facilityId,
        actorId: ctx.user.id,
        action: "sync.retried",
        entityType: "IntegrationSyncJob",
        entityId: job.id,
        after: { retriedFrom: opts.retriedFrom, status },
      });
    }
    return { jobId: job.id, status, ...counts, errorSummary: failed > 0 ? `${failed} of ${page.records.length} records could not be applied — the rest were applied.` : null };
  });
  return summary;
}

/** Retry a failed or partial job. Creates a NEW job with
 *  provenance.retriedFrom; records the failed job already applied
 *  come back as duplicates (idempotent — never re-applied). */
export async function retrySyncJob(db: Db, ctx: SessionContext, jobId: string): Promise<SyncSummary> {
  const job = await db.integrationSyncJob.findUnique({ where: { id: jobId } });
  if (!job) throw new Error("Sync job not found.");
  requireOrgAccess(ctx, job.organizationId);
  if (job.status !== "failed" && job.status !== "partial") {
    throw new Error("Only a failed or partial sync can be retried.");
  }
  return runSync(db, ctx, job.connectionId, (job.kind === "incremental" ? "incremental" : "full") as "full" | "incremental", { retriedFrom: job.id });
}

/** Arm the demo failure control: the NEXT sync on this connection
 *  fails in the chosen way, exactly once. Manager/Admin only. */
export async function armSyncFailure(db: Db, ctx: SessionContext, connectionId: string, failureKind: FailureKind): Promise<void> {
  const connection = await loadConnection(db, ctx, connectionId);
  await connectionCanRun(db, ctx, connection);
  await db.integrationConnection.update({
    where: { id: connection.id },
    data: { config: { failNextSync: failureKind } as Prisma.InputJsonValue },
  });
  await writeAuditEvent(db, {
    organizationId: ctx.user.organizationId,
    facilityId: connection.facilityId,
    actorId: ctx.user.id,
    action: "sync.failure-armed",
    entityType: "IntegrationConnection",
    entityId: connection.id,
    after: { failNextSync: failureKind },
  });
}

/** Test the connection against the simulator. Writes lastTestedAt +
 *  an audit event; never changes a record. Fails plainly when the
 *  demo failure mode is armed. */
export async function testConnection(db: Db, ctx: SessionContext, connectionId: string): Promise<{ ok: boolean; message: string }> {
  const connection = await loadConnection(db, ctx, connectionId);
  await connectionCanRun(db, ctx, connection);
  const adapter = adapterForSystem(connection.externalSystem.name);
  const armed = parseConfig(connection.config).failNextSync ?? null;
  const result = !adapter
    ? { ok: false, message: `No simulator is wired for ${connection.externalSystem.name}.` }
    : armed
      ? { ok: false, message: `Test failed — the simulated failure (${armed}) is armed for the next sync. Clear it by running a sync, or ask an Organization Admin.` }
      : await adapter.testConnection();
  await withTransactionRetry(db, async (tx) => {
    await tx.integrationConnection.update({ where: { id: connection.id }, data: { lastTestedAt: new Date() } });
    await writeAuditEvent(tx, {
      organizationId: ctx.user.organizationId,
      facilityId: connection.facilityId,
      actorId: ctx.user.id,
      action: "sync.test",
      entityType: "IntegrationConnection",
      entityId: connection.id,
      after: { ok: result.ok, message: result.message },
    });
  });
  return result;
}

/** Enable / disable a connection. Org Admin only — a Facility
 *  Manager can run a sync but cannot switch a connection off. */
export async function setConnectionEnabled(db: Db, ctx: SessionContext, connectionId: string, enabled: boolean): Promise<void> {
  if (!ctx.user.roles.includes("Organization Admin")) {
    throw new PermissionDeniedError("integrations.update", "Only an Organization Admin can enable or disable a connection.");
  }
  const connection = await loadConnection(db, ctx, connectionId);
  await withTransactionRetry(db, async (tx) => {
    await tx.integrationConnection.update({
      where: { id: connection.id },
      data: { status: enabled ? "connected" : "disabled" },
    });
    await writeAuditEvent(tx, {
      organizationId: ctx.user.organizationId,
      facilityId: connection.facilityId,
      actorId: ctx.user.id,
      action: enabled ? "sync.connection-enabled" : "sync.connection-disabled",
      entityType: "IntegrationConnection",
      entityId: connection.id,
    });
  });
}

// ---------- Lists / detail (UI reads) ----------

export interface ConnectionListRow {
  id: string;
  systemName: string;
  systemKind: string;
  vendor: string | null;
  facilityId: string | null;
  facilityName: string;
  status: string;
  lastTestedAt: Date | null;
  lastSyncAt: Date | null;
  lastOutcome: string | null;
  lastJobId: string | null;
  pendingOutbound: number;
  armedFailure: FailureKind | null;
  canRun: boolean;
}

export async function listConnections(db: Db, ctx: SessionContext, filters: { q?: string; kind?: string; status?: string } = {}): Promise<ConnectionListRow[]> {
  if (!hasPermission(ctx.user.roles, "integrations", "read")) return [];
  const allowed = await facilityIdsFor(db, ctx);
  const connections = await db.integrationConnection.findMany({
    where: { organizationId: ctx.user.organizationId, facilityId: { in: allowed } },
    include: { externalSystem: true, facility: true },
    orderBy: { createdAt: "asc" },
  });
  const rows: ConnectionListRow[] = [];
  for (const c of connections) {
    const lastJob = await db.integrationSyncJob.findFirst({
      where: { connectionId: c.id },
      orderBy: { createdAt: "desc" },
    });
    const counts = lastJob
      ? await db.integrationSyncRecord.groupBy({
          by: ["outcome"],
          where: { syncJobId: lastJob.id },
          _count: { outcome: true },
        })
      : [];
    const byOutcome = Object.fromEntries(counts.map((g) => [g.outcome, g._count.outcome]));
    const pendingOutbound = await db.integrationOutboundUpdate.count({
      where: { connectionId: c.id, status: "pending-approval" },
    });
    rows.push({
      id: c.id,
      systemName: c.externalSystem.name,
      systemKind: c.externalSystem.kind,
      vendor: c.externalSystem.vendor,
      facilityId: c.facilityId,
      facilityName: c.facility?.name ?? "Organisation",
      status: c.status,
      lastTestedAt: c.lastTestedAt,
      lastSyncAt: lastJob?.finishedAt ?? lastJob?.startedAt ?? null,
      lastOutcome: lastJob
        ? `${(byOutcome.applied ?? 0) + (byOutcome.updated ?? 0)} applied · ${byOutcome.duplicate ?? 0} duplicate${(byOutcome.duplicate ?? 0) === 1 ? "" : "s"} · ${byOutcome.failed ?? 0} failed`
        : null,
      lastJobId: lastJob?.id ?? null,
      pendingOutbound,
      armedFailure: parseConfig(c.config).failNextSync ?? null,
      canRun: hasPermission(ctx.user.roles, "integrations", "update") && c.status !== "disabled",
    });
  }
  const q = (filters.q ?? "").trim().toLowerCase();
  return rows.filter(
    (r) =>
      (!filters.kind || r.systemKind === filters.kind) &&
      (!filters.status || r.status === filters.status) &&
      (!q || `${r.systemName} ${r.facilityName} ${r.vendor ?? ""}`.toLowerCase().includes(q)),
  );
}

export async function getConnectionDetail(db: Db, ctx: SessionContext, connectionId: string) {
  needRead(ctx);
  const connection = await loadConnection(db, ctx, connectionId);
  const jobs = await db.integrationSyncJob.findMany({
    where: { connectionId: connection.id },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  const jobIds = jobs.map((j) => j.id);
  const records = jobIds.length
    ? await db.integrationSyncRecord.groupBy({ by: ["syncJobId", "outcome"], where: { syncJobId: { in: jobIds } }, _count: { outcome: true } })
    : [];
  const countsByJob = new Map<string, Record<string, number>>();
  for (const g of records) {
    const cur = countsByJob.get(g.syncJobId) ?? {};
    cur[g.outcome] = g._count.outcome;
    countsByJob.set(g.syncJobId, cur);
  }
  const outbound = await db.integrationOutboundUpdate.findMany({
    where: { connectionId: connection.id },
    orderBy: { createdAt: "desc" },
    include: { requestedBy: { select: { name: true } }, approvedBy: { select: { name: true } } },
  });
  return {
    connection: {
      id: connection.id,
      systemName: connection.externalSystem.name,
      systemKind: connection.externalSystem.kind,
      vendor: connection.externalSystem.vendor,
      facilityId: connection.facilityId,
      facilityName: connection.facility?.name ?? "Organisation",
      status: connection.status,
      lastTestedAt: connection.lastTestedAt,
      config: connection.config,
      armedFailure: parseConfig(connection.config).failNextSync ?? null,
      createdAt: connection.createdAt,
    },
    jobs: jobs.map((j) => ({
      ...j,
      counts: countsByJob.get(j.id) ?? {},
      canRetry: (j.status === "failed" || j.status === "partial") && hasPermission(ctx.user.roles, "integrations", "update"),
    })),
    outbound,
    canRun: hasPermission(ctx.user.roles, "integrations", "update"),
    canManage: ctx.user.roles.includes("Organization Admin"),
  };
}

export async function getSyncJobDetail(db: Db, ctx: SessionContext, jobId: string) {
  needRead(ctx);
  const job = await db.integrationSyncJob.findUnique({
    where: { id: jobId },
    include: { connection: { include: { externalSystem: true, facility: true } } },
  });
  if (!job) throw new Error("Sync job not found.");
  requireOrgAccess(ctx, job.organizationId);
  const allowed = await facilityIdsFor(db, ctx);
  requireFacilityAccess(ctx, allowed, job.connection.facilityId);
  const records = await db.integrationSyncRecord.findMany({
    where: { syncJobId: job.id },
    orderBy: [{ entityType: "asc" }, { externalId: "asc" }],
  });
  const history = await db.auditEvent.findMany({
    where: { organizationId: job.organizationId, entityType: "IntegrationSyncJob", entityId: job.id },
    orderBy: { createdAt: "asc" },
    include: { actor: { select: { name: true } } },
  });
  const retryOf = (job.provenance as { retriedFrom?: string } | null)?.retriedFrom ?? null;
  const retriedBy = await db.integrationSyncJob.findFirst({
    where: { organizationId: job.organizationId, provenance: { path: ["retriedFrom"], equals: job.id } },
    select: { id: true, status: true },
  });
  return {
    job,
    systemName: job.connection.externalSystem.name,
    facilityName: job.connection.facility?.name ?? "Organisation",
    records,
    history,
    retriedFrom: retryOf,
    retriedBy,
    canRetry: (job.status === "failed" || job.status === "partial") && hasPermission(ctx.user.roles, "integrations", "update"),
  };
}

/** The sync-origin line for a document detail page: "Received via
 *  sync — <system> · job <id> · <time>", derived from the ledger. No
 *  new Document column. */
export async function getSyncOriginForDocument(db: Db, documentId: string): Promise<{ systemName: string; jobId: string; syncedAt: Date; connectionId: string } | null> {
  const record = await db.integrationSyncRecord.findFirst({
    where: { entityType: "document", entityId: documentId },
    orderBy: { syncedAt: "desc" },
    include: { connection: { include: { externalSystem: true } }, syncJob: true },
  });
  if (!record) return null;
  return { systemName: record.connection.externalSystem.name, jobId: record.syncJobId, syncedAt: record.syncedAt, connectionId: record.connectionId };
}

/** Has this failed/partial job been retried to success? Drives the
 *  inbox item (a retried-to-success job stops appearing) and the
 *  reports figure. */
export async function jobHasSuccessfulRetry(db: Db, jobId: string): Promise<boolean> {
  const retry = await db.integrationSyncJob.findFirst({
    where: { provenance: { path: ["retriedFrom"], equals: jobId }, status: "succeeded" },
    select: { id: true },
  });
  return retry !== null;
}

export async function listFailedSyncJobs(db: Db, ctx: SessionContext): Promise<{ job: Prisma.IntegrationSyncJobGetPayload<{ include: { connection: { include: { externalSystem: true; facility: true } } } }>; applied: number }[]> {
  if (!hasPermission(ctx.user.roles, "integrations", "read")) return [];
  const allowed = await facilityIdsFor(db, ctx);
  const jobs = await db.integrationSyncJob.findMany({
    where: {
      organizationId: ctx.user.organizationId,
      status: { in: ["failed", "partial"] },
      connection: { facilityId: { in: allowed } },
    },
    include: { connection: { include: { externalSystem: true, facility: true } } },
    orderBy: { createdAt: "desc" },
  });
  const out: { job: (typeof jobs)[number]; applied: number }[] = [];
  for (const job of jobs) {
    if (await jobHasSuccessfulRetry(db, job.id)) continue;
    out.push({ job, applied: Math.max(0, job.recordsProcessed - job.recordsFailed) });
  }
  return out;
}

// ---------- Authorized outbound ----------

export const OUTBOUND_KINDS = ["appointment-confirmation", "handover-summary"] as const;

export async function requestOutboundUpdate(
  db: Db,
  ctx: SessionContext,
  input: { connectionId: string; kind: string; targetType: string; targetId: string },
): Promise<{ id: string; status: string }> {
  needRun(ctx);
  const connection = await loadConnection(db, ctx, input.connectionId);
  if (!OUTBOUND_KINDS.includes(input.kind as (typeof OUTBOUND_KINDS)[number])) {
    throw new Error("That kind of outbound update is not on the approved list.");
  }
  let facilityId: string | null = null;
  let payloadSummary: Record<string, unknown>;
  if (input.kind === "appointment-confirmation") {
    if (input.targetType !== "appointment-reference") throw new Error("An appointment confirmation needs an appointment reference.");
    const appt = await db.clinicAppointmentReference.findUnique({
      where: { id: input.targetId },
      include: { referral: true },
    });
    if (!appt) throw new Error("Appointment not found.");
    requireOrgAccess(ctx, appt.organizationId);
    facilityId = appt.referral.facilityId;
    const allowed = await facilityIdsFor(db, ctx);
    requireFacilityAccess(ctx, allowed, facilityId);
    if (connection.facilityId !== facilityId) throw new Error("That appointment belongs to a different facility than this connection.");
    payloadSummary = {
      kind: input.kind,
      targetType: input.targetType,
      targetId: input.targetId,
      referenceNo: appt.referral.referenceNo,
      specialist: appt.specialistName,
      scheduledAt: appt.scheduledAt.toISOString(),
      location: appt.location,
    };
  } else {
    if (input.targetType !== "handover") throw new Error("A handover summary needs a signed handover.");
    const handover = await db.ltcShiftHandover.findUnique({ where: { id: input.targetId } });
    if (!handover) throw new Error("Handover not found.");
    requireOrgAccess(ctx, handover.organizationId);
    facilityId = handover.facilityId;
    const allowed = await facilityIdsFor(db, ctx);
    requireFacilityAccess(ctx, allowed, facilityId);
    if (connection.facilityId !== facilityId) throw new Error("That handover belongs to a different facility than this connection.");
    if (handover.status !== "signed") {
      throw new Error("Only a signed handover can be sent. This handover is not signed yet.");
    }
    payloadSummary = {
      kind: input.kind,
      targetType: input.targetType,
      targetId: input.targetId,
      shiftDate: handover.shiftDate.toISOString(),
      outgoingShift: handover.outgoingShift,
      boundaryAt: handover.boundaryAt.toISOString(),
    };
  }
  // One pending request per target: drafting twice does not queue twice.
  const existing = await db.integrationOutboundUpdate.findFirst({
    where: { connectionId: connection.id, kind: input.kind, targetType: input.targetType, targetId: input.targetId, status: "pending-approval" },
  });
  if (existing) return { id: existing.id, status: existing.status };
  const created = await withTransactionRetry(db, async (tx) => {
    const row = await tx.integrationOutboundUpdate.create({
      data: {
        organizationId: ctx.user.organizationId,
        facilityId: facilityId!,
        connectionId: connection.id,
        kind: input.kind,
        targetType: input.targetType,
        targetId: input.targetId,
        payloadSummary: payloadSummary as Prisma.InputJsonValue,
        status: "pending-approval",
        requestedById: ctx.user.id,
      },
    });
    await writeAuditEvent(tx, {
      organizationId: ctx.user.organizationId,
      facilityId,
      actorId: ctx.user.id,
      action: "sync.outbound-requested",
      entityType: "IntegrationOutboundUpdate",
      entityId: row.id,
      after: { kind: input.kind, targetType: input.targetType, targetId: input.targetId },
    });
    await notifyManagers(
      tx,
      ctx.user.organizationId,
      ctx.user.id,
      facilityId,
      "An outbound update is waiting for approval. Open Integrations to review it.",
      `/app/integrations/${connection.id}`,
      row.id,
    );
    return row;
  });
  return { id: created.id, status: created.status };
}

export async function approveOutboundUpdate(db: Db, ctx: SessionContext, updateId: string): Promise<{ id: string; status: string; ackId: string | null }> {
  needRun(ctx);
  const update = await db.integrationOutboundUpdate.findUnique({
    where: { id: updateId },
    include: { connection: { include: { externalSystem: true } } },
  });
  if (!update) throw new Error("Outbound update not found.");
  requireOrgAccess(ctx, update.organizationId);
  const allowed = await facilityIdsFor(db, ctx);
  requireFacilityAccess(ctx, allowed, update.facilityId);
  if (update.status !== "pending-approval") {
    throw new Error(`This update is ${update.status} — only a pending update can be approved.`);
  }
  const adapter = adapterForSystem(update.connection.externalSystem.name);
  if (!adapter) throw new Error(`No simulator is wired for ${update.connection.externalSystem.name}.`);
  const ack = await adapter.sendApprovedUpdate(update.payloadSummary as Record<string, unknown>);
  const now = new Date();
  const result = await withTransactionRetry(db, async (tx) => {
    await tx.integrationOutboundUpdate.update({
      where: { id: update.id },
      data: { status: "approved", approvedById: ctx.user.id, approvedAt: now },
    });
    await writeAuditEvent(tx, {
      organizationId: update.organizationId,
      facilityId: update.facilityId,
      actorId: ctx.user.id,
      action: "sync.outbound-approved",
      entityType: "IntegrationOutboundUpdate",
      entityId: update.id,
      after: { kind: update.kind, targetType: update.targetType },
    });
    await tx.integrationOutboundUpdate.update({ where: { id: update.id }, data: { status: "sent", sentAt: now } });
    await writeAuditEvent(tx, {
      organizationId: update.organizationId,
      facilityId: update.facilityId,
      actorId: ctx.user.id,
      action: "sync.outbound-sent",
      entityType: "IntegrationOutboundUpdate",
      entityId: update.id,
      // Pointers only — no patient / resident name in the after payload.
      after: { kind: update.kind, targetType: update.targetType, targetId: update.targetId },
    });
    const done = await tx.integrationOutboundUpdate.update({
      where: { id: update.id },
      data: { status: "acknowledged", acknowledgedAt: now, simulatorAckId: ack.ackId },
    });
    await writeAuditEvent(tx, {
      organizationId: update.organizationId,
      facilityId: update.facilityId,
      actorId: ctx.user.id,
      action: "sync.outbound-acknowledged",
      entityType: "IntegrationOutboundUpdate",
      entityId: update.id,
      after: { simulatorAckId: ack.ackId },
    });
    if (update.requestedById && update.requestedById !== ctx.user.id) {
      await createNotification(tx, update.organizationId, ctx.user.id, {
        userId: update.requestedById,
        kind: "info",
        text: "An outbound update you requested was acknowledged. Open Integrations to see it.",
        targetScreen: `/app/integrations/${update.connectionId}`,
        targetEntityId: update.id,
      });
    }
    return done;
  });
  return { id: result.id, status: result.status, ackId: result.simulatorAckId };
}

export async function rejectOutboundUpdate(db: Db, ctx: SessionContext, updateId: string, reason: string): Promise<void> {
  needRun(ctx);
  if (!reason.trim()) throw new Error("Give a reason for rejecting the update.");
  const update = await db.integrationOutboundUpdate.findUnique({ where: { id: updateId } });
  if (!update) throw new Error("Outbound update not found.");
  requireOrgAccess(ctx, update.organizationId);
  const allowed = await facilityIdsFor(db, ctx);
  requireFacilityAccess(ctx, allowed, update.facilityId);
  if (update.status !== "pending-approval") {
    throw new Error(`This update is ${update.status} — only a pending update can be rejected.`);
  }
  await withTransactionRetry(db, async (tx) => {
    await tx.integrationOutboundUpdate.update({
      where: { id: update.id },
      data: { status: "rejected", rejectionReason: reason.trim() },
    });
    await writeAuditEvent(tx, {
      organizationId: update.organizationId,
      facilityId: update.facilityId,
      actorId: ctx.user.id,
      action: "sync.outbound-rejected",
      entityType: "IntegrationOutboundUpdate",
      entityId: update.id,
      after: { kind: update.kind, reason: reason.trim() },
    });
  });
}

// ---------- Reporting (derived on read, never stored) ----------

export interface IntegrationReportFigures {
  from: Date | null;
  succeeded: number;
  failedNow: number;
  duplicates: number;
  outboundAcknowledged: number;
}

export async function integrationReportFigures(db: Db, ctx: SessionContext, period: string, now: Date = new Date()): Promise<IntegrationReportFigures> {
  const range = periodRange(period, now);
  const allowed = await facilityIdsFor(db, ctx);
  const where: Prisma.IntegrationSyncJobWhereInput = {
    organizationId: ctx.user.organizationId,
    connection: { facilityId: { in: allowed } },
    ...(range ? { createdAt: { gte: range.from, lte: range.to } } : {}),
  };
  const [succeeded, failedJobs, duplicates, outboundAcknowledged] = await Promise.all([
    db.integrationSyncJob.count({ where: { ...where, status: "succeeded" } }),
    db.integrationSyncJob.findMany({
      where: { organizationId: ctx.user.organizationId, connection: { facilityId: { in: allowed } }, status: { in: ["failed", "partial"] } },
      select: { id: true },
    }),
    db.integrationSyncRecord.count({
      where: {
        organizationId: ctx.user.organizationId,
        outcome: "duplicate",
        connection: { facilityId: { in: allowed } },
        ...(range ? { syncedAt: { gte: range.from, lte: range.to } } : {}),
      },
    }),
    db.integrationOutboundUpdate.count({
      where: {
        organizationId: ctx.user.organizationId,
        facilityId: { in: allowed },
        status: "acknowledged",
        ...(range ? { acknowledgedAt: { gte: range.from, lte: range.to } } : {}),
      },
    }),
  ]);
  let failedNow = 0;
  for (const j of failedJobs) {
    if (!(await jobHasSuccessfulRetry(db, j.id))) failedNow += 1;
  }
  return { from: range?.from ?? null, succeeded, failedNow, duplicates, outboundAcknowledged };
}
