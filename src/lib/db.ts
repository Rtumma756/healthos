// HealthOS database client — lazy, so the Next.js build succeeds with
// NO database attached (Vercel Hobby deploy has no DATABASE_URL until the
// hosted project exists). Pages that need the database call getDb() inside
// the request handler (with `export const dynamic = "force-dynamic"`) and
// render a plain "database not connected" state when it throws — they
// never fake data and never crash the build.
import { PrismaClient, type Prisma } from "@prisma/client";

export class DatabaseNotConfiguredError extends Error {
  constructor() {
    super("DATABASE_URL is not set — no database is connected.");
    this.name = "DatabaseNotConfiguredError";
  }
}

let client: PrismaClient | null = null;

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

export function getDb(): PrismaClient {
  if (!process.env.DATABASE_URL) throw new DatabaseNotConfiguredError();
  if (!client) {
    client = new PrismaClient({
      log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
    });
  }
  return client;
}

// ---------------------------------------------------------------------------
// P1 retry wrapper (Dec 11, 2026 — user-approved).
//
// Live failure: every interactive-transaction write on Vercel failed
// with a plain `Error: Connection closed.` (digest 4136430359), while
// reads and single-statement writes worked, and the identical
// transaction succeeded from the VM. Diagnosis
// (P1-DIAGNOSIS-2026-12-11.md): the transaction is handed a pooled
// connection that went stale while the function instance was
// suspended/idle. connection_limit=1 did NOT cure it (gate probe
// failed identically, 2026-12-11T13:31:57Z).
//
// Fix: run the interactive transaction; if — and only if — it throws
// a "Connection closed." error, retry the WHOLE transaction exactly
// once. The Prisma engine discards the dead connection after the
// failure, so the retry opens a fresh one. One retry only: no loop,
// no backoff. Any other error, or a second failure, propagates
// unchanged.
//
// Safety contract for callers: the callback must contain ONLY
// database work through `tx` (plus pure computation). No email, HTTP,
// file/storage writes, or other external side effects inside the
// callback — those would run twice on a retry. Audited Dec 11, 2026:
// every interactive-transaction call site in src/ satisfies this
// (notifications are in-app DB rows; the simulated voice transfer is
// a pure function; storage/adapter calls happen before the
// transaction). Keep it that way.
// ---------------------------------------------------------------------------

/** Distinctive server-log marker, so Vercel runtime logs prove when
 *  the retry engages. Contains no secrets or record data. */
export const TX_RETRY_LOG_MARKER =
  "[healthos-tx-retry] interactive transaction failed with Connection closed. — retrying once";

/**
 * True only for the stale-pooled-connection failure. Prisma surfaces
 * it as a plain Error whose message is exactly "Connection closed."
 * (verified in Vercel runtime logs, Dec 11, 2026 — no Prisma error
 * code). Match that phrase narrowly, allowing a wrapping prefix /
 * suffix and a `cause` chain, but nothing else: other connection
 * errors (timeouts, auth, pool exhaustion) must NOT retry.
 */
export function isConnectionClosedError(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current != null; depth += 1) {
    const message =
      current instanceof Error
        ? current.message
        : typeof current === "string"
          ? current
          : null;
    if (message !== null && /(^|[\s:])Connection closed\.?($|[\s:])/.test(message.trim())) {
      return true;
    }
    current =
      typeof current === "object" && "cause" in current
        ? (current as { cause?: unknown }).cause
        : null;
  }
  return false;
}

/**
 * Run an interactive transaction with a single retry on
 * "Connection closed." — see the P1 note above. Drop-in replacement
 * for `db.$transaction(fn)`: same callback, same return value, same
 * errors (except a healed stale connection).
 */
export async function withTransactionRetry<T>(
  db: PrismaClient,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  try {
    return await db.$transaction(fn);
  } catch (err) {
    if (!isConnectionClosedError(err)) throw err;
    console.warn(TX_RETRY_LOG_MARKER);
    return db.$transaction(fn);
  }
}
