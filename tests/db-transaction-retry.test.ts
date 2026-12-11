// P1 retry wrapper (Dec 11, 2026) — unit tests with a mock client.
// No database needed: $transaction is scripted to succeed / fail so
// the retry policy itself is what is under test. Exactly one retry,
// only on "Connection closed.", everything else propagates.
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  isConnectionClosedError,
  TX_RETRY_LOG_MARKER,
  withTransactionRetry,
} from "../src/lib/db";

type TxFn = (tx: unknown) => Promise<unknown>;

/** Mock PrismaClient whose $transaction runs the callback against a
 *  fake tx, after optionally throwing a scripted error per attempt. */
function mockDb(script: Array<Error | null>) {
  const attempts: number[] = [];
  const db = {
    $transaction: vi.fn(async (fn: TxFn) => {
      const attempt = attempts.length;
      attempts.push(attempt);
      const failure = script[attempt] ?? null;
      if (failure) throw failure;
      return fn({ fakeTx: true });
    }),
  };
  return { db: db as unknown as PrismaClient, attempts, raw: db };
}

describe("withTransactionRetry (P1 stale pooled connection)", () => {
  it("success on first try — no retry, value passes through", async () => {
    const { db, attempts } = mockDb([null]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await withTransactionRetry(db, async () => "done");
      expect(result).toBe("done");
      expect(attempts).toHaveLength(1);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("Connection closed. then success — exactly one retry, marker logged", async () => {
    // Callback itself dies mid-transaction on attempt 1 (the live
    // shape: BEGIN / first statement on a stale pooled connection).
    const { db, attempts } = mockDb([null, null]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let callbackRuns = 0;
    try {
      const result = await withTransactionRetry(db, async () => {
        callbackRuns += 1;
        if (callbackRuns === 1) throw new Error("Connection closed.");
        return "healed";
      });
      expect(result).toBe("healed");
      expect(attempts).toHaveLength(2);
      // The whole callback re-runs on the retry (fresh transaction).
      expect(callbackRuns).toBe(2);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(TX_RETRY_LOG_MARKER);
    } finally {
      warn.mockRestore();
    }
  });

  it("Connection closed. twice — propagates, exactly two attempts, no third", async () => {
    const second = new Error("Connection closed.");
    const { db, attempts } = mockDb([new Error("Connection closed."), second]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(withTransactionRetry(db, async () => "never")).rejects.toBe(second);
      expect(attempts).toHaveLength(2);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("other error — no retry, propagates unchanged", async () => {
    const boom = new Error("Unique constraint failed on the fields: (`email`)");
    const { db, attempts } = mockDb([boom]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(withTransactionRetry(db, async () => "never")).rejects.toBe(boom);
      expect(attempts).toHaveLength(1);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("business-rule error thrown by the callback — no retry", async () => {
    const { db, attempts } = mockDb([null, null]);
    await expect(
      withTransactionRetry(db, async () => {
        throw new Error("This account is not waiting for approval.");
      }),
    ).rejects.toThrow("not waiting for approval");
    expect(attempts).toHaveLength(1);
  });
});

describe("isConnectionClosedError matching", () => {
  it("matches the exact Prisma surface and narrow wrappings", () => {
    expect(isConnectionClosedError(new Error("Connection closed."))).toBe(true);
    expect(isConnectionClosedError(new Error("Connection closed"))).toBe(true);
    expect(
      isConnectionClosedError(new Error("Transaction API error: Connection closed.")),
    ).toBe(true);
    expect(
      isConnectionClosedError(new Error("wrapper", { cause: new Error("Connection closed.") })),
    ).toBe(true);
  });

  it("does not match other connection or business errors", () => {
    expect(isConnectionClosedError(new Error("Server has closed the connection."))).toBe(false);
    expect(isConnectionClosedError(new Error("Timed out fetching a new connection"))).toBe(false);
    expect(isConnectionClosedError(new Error("connection closed"))).toBe(false);
    expect(isConnectionClosedError(new Error("The connection was closed by the user"))).toBe(false);
    expect(isConnectionClosedError(null)).toBe(false);
    expect(isConnectionClosedError(undefined)).toBe(false);
    expect(isConnectionClosedError({ code: "P2028" })).toBe(false);
  });
});
