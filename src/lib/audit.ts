// HealthOS append-only, hash-chained audit log — server-side writer.
// Event shape: Care Handover actor/action/detail (#8). Chain: KeySentry
// hash chain (#39). EVERY mutation invokes writeAuditEvent. Application
// code must NEVER update or delete audit rows: a database trigger (see
// supabase/append-only-triggers.sql, embedded in the migration) rejects
// UPDATE and DELETE on audit_events, so history cannot be rewritten even
// by accident. Undo writes a REVERSAL line, never deletes the original.
//
// Chain: hash = sha256(prevHash | orgId | actorId | action | entityType |
// entityId | at | canonical(before) | canonical(after)). The first row in
// an organisation chains from "GENESIS". verifyAuditChain() recomputes
// every link; tampering with any row breaks the chain from that row on.
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";

export interface AuditInput {
  organizationId: string;
  facilityId?: string | null;
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: Prisma.InputJsonValue | null;
  after?: Prisma.InputJsonValue | null;
}

type Db = PrismaClient | Prisma.TransactionClient;

export const GENESIS_HASH = "GENESIS";

export function canonicalJson(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  return canonicalValue(value);
}

// Recursive sorted-key canonicalisation. Strings are JSON-quoted here
// (unlike the top-level string case above, which the old function
// returned raw): nested strings must be quoted, or the output differs
// from JSON.stringify on order-preserving payloads and pre-fix rows
// stop verifying. canonicalValue(value) === JSON.stringify(value)
// whenever value's keys are already in sorted order, so old rows whose
// JSONB order matches their insertion order keep verifying, while rows
// whose keys JSONB reordered now hash identically on write and verify.
function canonicalValue(value: unknown): string {
  if (value == null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) {
    return `[${value.map((v) => (v === undefined ? "null" : canonicalValue(v))).join(",")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    // Postgres JSONB normalises object key order on read-back, so plain
    // JSON.stringify (insertion order) hashes differently after a
    // round-trip and verifyAuditChain() reports a false break. Sort keys
    // recursively so the write path and the verify path hash identically
    // no matter what order the keys come back in.
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalValue(obj[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function computeAuditHash(input: {
  prevHash: string;
  organizationId: string;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  at: Date;
  before: unknown;
  after: unknown;
}): string {
  const parts = [
    input.prevHash,
    input.organizationId,
    input.actorId ?? "",
    input.action,
    input.entityType,
    input.entityId ?? "",
    input.at.toISOString(),
    canonicalJson(input.before),
    canonicalJson(input.after),
  ];
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

export async function writeAuditEvent(db: Db, input: AuditInput): Promise<void> {
  const at = new Date();
  // The chain link is the chain HEAD for this org: the row whose hash
  // no other row points back to. Ordering by createdAt alone is not
  // deterministic when two events land in the same millisecond (rapid
  // sequential writes; exposed Dec 26, 2026 by the date-frozen test
  // fixtures) and could fork the chain. Runs inside the caller's
  // transaction where one exists, so the link is atomic with the
  // mutation it records. Beta-scale cost: two hash columns per write.
  const links = await db.auditEvent.findMany({
    where: { organizationId: input.organizationId },
    select: { hash: true, prevHash: true, createdAt: true },
  });
  const pointedTo = new Set(links.map((l) => l.prevHash));
  const heads = links
    .filter((l) => !pointedTo.has(l.hash))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const prevHash = heads[0]?.hash ?? GENESIS_HASH;
  const hash = computeAuditHash({
    prevHash,
    organizationId: input.organizationId,
    actorId: input.actorId ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId ?? null,
    at,
    before: input.before ?? null,
    after: input.after ?? null,
  });
  await db.auditEvent.create({
    data: {
      organizationId: input.organizationId,
      facilityId: input.facilityId ?? null,
      actorId: input.actorId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      before: (input.before ?? undefined) as Prisma.InputJsonValue | undefined,
      after: (input.after ?? undefined) as Prisma.InputJsonValue | undefined,
      prevHash,
      hash,
      createdAt: at,
    },
  });
}

/** Recompute the whole chain for an org. Returns the first broken link, if any. */
export async function verifyAuditChain(
  db: Db,
  organizationId: string,
): Promise<{ ok: boolean; checked: number; brokenAtId?: string; reason?: string }> {
  const unordered = await db.auditEvent.findMany({
    where: { organizationId },
  });
  // Walk the prevHash links from GENESIS instead of trusting
  // createdAt order (same-millisecond events have no stable order).
  // A fork (two rows claiming one prevHash) or an orphan row that
  // the walk never reaches is a broken chain.
  const byPrev = new Map<string, (typeof unordered)[number]>();
  for (const row of unordered) {
    if (byPrev.has(row.prevHash)) {
      return { ok: false, checked: unordered.length, brokenAtId: row.id, reason: "fork — two rows claim the same prevHash" };
    }
    byPrev.set(row.prevHash, row);
  }
  const rows: typeof unordered = [];
  let cursor = byPrev.get(GENESIS_HASH);
  while (cursor) {
    rows.push(cursor);
    cursor = byPrev.get(cursor.hash);
  }
  if (rows.length !== unordered.length) {
    const reached = new Set(rows.map((r) => r.id));
    const orphan = unordered.find((r) => !reached.has(r.id));
    return { ok: false, checked: unordered.length, brokenAtId: orphan?.id, reason: "orphan row not reachable from GENESIS" };
  }
  let expectedPrev = GENESIS_HASH;
  for (const row of rows) {
    if (row.prevHash !== expectedPrev) {
      return { ok: false, checked: rows.length, brokenAtId: row.id, reason: `prevHash mismatch (expected link to ${expectedPrev.slice(0, 12)}…)` };
    }
    const recomputed = computeAuditHash({
      prevHash: row.prevHash,
      organizationId: row.organizationId,
      actorId: row.actorId,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      at: row.createdAt,
      before: row.before,
      after: row.after,
    });
    if (recomputed !== row.hash) {
      return { ok: false, checked: rows.length, brokenAtId: row.id, reason: "hash mismatch — row contents were altered" };
    }
    expectedPrev = row.hash;
  }
  return { ok: true, checked: rows.length };
}

// CSV export of audit rows. Values are quoted; the export is a view over
// the log, never an edit.
export interface AuditRow {
  at: Date;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
}

export function auditEventsToCsv(rows: AuditRow[]): string {
  const q = (v: unknown): string => {
    const s = v == null ? "" : typeof v === "string" ? v : JSON.stringify(v);
    return `"${s.replace(/"/g, '""')}"`;
  };
  const header = ["at", "actorId", "action", "entityType", "entityId", "before", "after"].join(",");
  const lines = rows.map((r) =>
    [r.at.toISOString(), r.actorId, r.action, r.entityType, r.entityId, r.before, r.after].map(q).join(","),
  );
  return [header, ...lines].join("\n");
}
