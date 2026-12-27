// Dec 26, 2026 slice: streaming raw-body cap (Twilio webhook),
// PHIPA gate scaffold flag-off, CORP header. Pure unit/source tests.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";
import { readRawBody } from "../src/lib/http-guard";
import { phipaGateState, realPhiAllowed } from "../src/lib/phipa-gates";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8");
const post = (body: string, headers: Record<string, string> = {}) =>
  new Request("https://x.example/hook", { method: "POST", body, headers });

describe("readRawBody streaming cap", () => {
  it("returns exact bytes under the cap (signature-safe)", async () => {
    const res = await readRawBody(post("CallSid=CA1&CallStatus=completed"), 1024);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.body.toString("utf8")).toBe("CallSid=CA1&CallStatus=completed");
  });
  it("rejects oversized actual bytes with 413", async () => {
    const res = await readRawBody(post("x".repeat(5000)), 1024);
    expect(res).toEqual({ ok: false, status: 413, error: "That request is too large." });
  });
  it("rejects by declared content-length before reading", async () => {
    const res = await readRawBody(post("small", { "content-length": "99999" }), 1024);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(413);
  });
  it("accepts a body exactly at the cap", async () => {
    const res = await readRawBody(post("x".repeat(1024)), 1024);
    expect(res.ok).toBe(true);
  });
});

describe("PHIPA gate scaffold is flag-off honest", () => {
  it("defaults every gate to not done and refuses real PHI", () => {
    expect(Object.values(phipaGateState({})).every((v) => v === false)).toBe(true);
    expect(realPhiAllowed({})).toBe(false);
  });
  it("only the exact value 'done' counts — typos/truthy strings do not", () => {
    const env = {
      HEALTHOS_PHIPA_PIA: "true",
      HEALTHOS_PHIPA_BREACH_PROCESS: "1",
      HEALTHOS_PHIPA_FACILITY_AGREEMENT: "done ",
      HEALTHOS_PHIPA_FACILITY_APPROVAL: "DONE",
    };
    expect(realPhiAllowed(env)).toBe(false);
  });
  it("all four explicitly done is the only true case", () => {
    const env = Object.fromEntries(
      ["HEALTHOS_PHIPA_PIA", "HEALTHOS_PHIPA_BREACH_PROCESS",
       "HEALTHOS_PHIPA_FACILITY_AGREEMENT", "HEALTHOS_PHIPA_FACILITY_APPROVAL"]
        .map((k) => [k, "done"]),
    );
    expect(realPhiAllowed(env)).toBe(true);
  });
});

describe("route wiring (source)", () => {
  it("Twilio webhook caps the body and never buffers unbounded", () => {
    const src = read("src/app/api/voice/webhooks/twilio/route.ts");
    expect(src).toContain("readRawBody(req, MAX_WEBHOOK_BYTES)");
    expect(src).not.toContain("arrayBuffer()");
  });
  it("MFA setup-begin is rate limited per user", () => {
    expect(read("src/app/api/auth/mfa/setup-begin/route.ts")).toContain("mfa-setup-begin:");
  });
  it("audit export CSV is no-store", () => {
    expect(read("src/app/api/audit/export/route.ts")).toContain('"Cache-Control": "no-store"');
  });
  it("CORP same-origin header ships on every route", async () => {
    const rules = await nextConfig.headers!();
    const byKey = new Map(rules[0].headers.map((h) => [h.key, h.value]));
    expect(byKey.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
  });
});
