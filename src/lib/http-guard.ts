// HTTP guards for mutating API routes — audit fix round, Dec 21, 2026.
//
// Three small, dependency-free defences the route handlers were missing:
//  1. Same-origin check (CSRF defence-in-depth). Session cookies are
//     SameSite=Lax and Next server actions verify Origin themselves, but
//     the hand-written POST routes under src/app/api did not. Browsers
//     always send Origin on POST fetches, so a present-but-foreign Origin
//     is rejected; an absent Origin (non-browser client, which cannot be
//     ridden by a cross-site form/fetch anyway) is allowed through to the
//     route's own auth checks.
//  2. JSON body size cap, enforced on the bytes actually read (not just
//     the Content-Length header, which can lie or be absent).
//  3. A best-effort in-memory rate limiter for credential endpoints
//     (sign-in / register / MFA verify). HONEST LIMIT: on serverless
//     this is per-instance memory, so it slows a single-source brute
//     force but is not a distributed limiter — a shared store (e.g.
//     Upstash) is the recorded residual, not claimed here.

export function isSameOriginRequest(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const host = req.headers.get("host");
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export type JsonBodyResult<T> =
  | { ok: true; body: T }
  | { ok: false; status: 400 | 413; error: string };

export async function readJsonBody<T>(req: Request, maxBytes: number): Promise<JsonBodyResult<T>> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, status: 413, error: "That request is too large." };
  }
  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, status: 400, error: "Invalid request." };
  }
  if (new TextEncoder().encode(text).length > maxBytes) {
    return { ok: false, status: 413, error: "That request is too large." };
  }
  try {
    return { ok: true, body: JSON.parse(text) as T };
  } catch {
    return { ok: false, status: 400, error: "Invalid request." };
  }
}

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;

/**
 * Fixed-window limiter. Returns true when the caller is over the limit.
 * Keyed by the caller (e.g. `signin:<ip>:<email>`); the map is bounded
 * so an attacker spraying keys cannot grow it without limit.
 */
export function isRateLimited(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): boolean {
  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    if (buckets.size >= MAX_BUCKETS) {
      for (const [k, v] of buckets) {
        if (v.resetAt <= now) buckets.delete(k);
      }
      if (buckets.size >= MAX_BUCKETS) return true; // fail closed under spray
    }
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  existing.count += 1;
  return existing.count > limit;
}

/** Test hook — clears all limiter state. */
export function resetRateLimiterForTests(): void {
  buckets.clear();
}

export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim() || "unknown";
  return req.headers.get("x-real-ip") ?? "unknown";
}

export type RawBodyResult =
  | { ok: true; body: Buffer }
  | { ok: false; status: 400 | 413; error: string };

/**
 * Streaming raw-body cap (Dec 26, 2026): reads at most maxBytes+1
 * bytes and stops, so an oversized body is never fully buffered
 * before rejection. Used by the Twilio webhook, which previously
 * did an unbounded req.arrayBuffer() before signature checks and
 * needs the exact raw bytes for HMAC verification.
 */
export async function readRawBody(req: Request, maxBytes: number): Promise<RawBodyResult> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, status: 413, error: "That request is too large." };
  }
  if (!req.body) return { ok: true, body: Buffer.alloc(0) };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, status: 413, error: "That request is too large." };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: "Invalid request." };
  }
  return { ok: true, body: Buffer.concat(chunks) };
}
