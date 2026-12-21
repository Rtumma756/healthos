// Audit fix round, Dec 21, 2026 — regression tests for the security
// headers, honest Beta/demo/PHIPA labels, and API-route guards added in
// that round. Pure unit/source tests: no database, no network.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import nextConfig from "../next.config";
import {
  isRateLimited,
  isSameOriginRequest,
  readJsonBody,
  resetRateLimiterForTests,
} from "../src/lib/http-guard";
import { clearSessionCookie, sessionCookie } from "../src/lib/auth";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8");

describe("security headers (next.config.ts)", () => {
  it("applies the full header set to every route", async () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    const rules = await nextConfig.headers!();
    expect(rules).toHaveLength(1);
    expect(rules[0].source).toBe("/:path*");
    const byKey = new Map(rules[0].headers.map((h) => [h.key, h.value]));

    const csp = byKey.get("Content-Security-Policy") ?? "";
    for (const directive of [
      "default-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "object-src 'none'",
      "form-action 'self'",
      "connect-src 'self'",
    ]) {
      expect(csp).toContain(directive);
    }
    // No wildcard sources anywhere in the policy.
    expect(csp).not.toContain("*");

    expect(byKey.get("X-Frame-Options")).toBe("DENY");
    expect(byKey.get("X-Content-Type-Options")).toBe("nosniff");
    expect(byKey.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(byKey.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
    const permissions = byKey.get("Permissions-Policy") ?? "";
    expect(permissions).toContain("camera=()");
    expect(permissions).toContain("geolocation=()");
    expect(permissions).toContain("microphone=(self)");
  });
});

describe("honest Beta / demo / PHIPA labels", () => {
  it("metadata title and description carry Beta demo + PHIPA gates", () => {
    const layout = read("src/app/layout.tsx");
    expect(layout).toContain("Beta demo");
    expect(layout).toContain("synthetic data only");
    expect(layout).toContain("not for real patient or resident data");
    expect(layout).toContain("PHIPA process gates");
    expect(layout).toContain("documented, not done");
  });

  it("landing page shows Beta demo and the PHIPA-gate honesty line", () => {
    const page = read("src/app/page.tsx");
    expect(page).toContain("Beta demo");
    expect(page).toContain("Synthetic demo data");
    expect(page).toContain("PHIPA gates documented, not claimed done");
    expect(page).not.toMatch(/PHIPA[- ]compliant/i);
  });

  it("every auth page (shared shell) shows the Beta demo warning", () => {
    const shell = read("src/app/auth/ui.tsx");
    expect(shell).toContain("Beta demo — synthetic data only");
    expect(shell).toContain("Not for real patient or resident");
    expect(shell).toContain("PHIPA process gates are documented, not done");
  });

  it("signed-in shell banner carries Beta + PHIPA gates", () => {
    const ui = read("src/components/ui.tsx");
    expect(ui).toContain("Beta demo — synthetic data only");
    expect(ui).toContain("PHIPA process gates are documented, not done");
  });

  it("voice surface does not claim Twilio is live", () => {
    const voice = read("src/app/app/voice/page.tsx");
    expect(voice).toContain("Simulated rows are demo data only");
    expect(voice).toContain("no real call was placed");
  });
});

describe("http-guard: same-origin check", () => {
  const req = (headers: Record<string, string>) =>
    new Request("https://healthos.example/api/auth/signin", { method: "POST", headers });

  it("allows a matching Origin", () => {
    expect(isSameOriginRequest(req({ origin: "https://healthos.example", host: "healthos.example" }))).toBe(true);
  });

  it("rejects a foreign Origin", () => {
    expect(isSameOriginRequest(req({ origin: "https://evil.example", host: "healthos.example" }))).toBe(false);
  });

  it("rejects a malformed Origin", () => {
    expect(isSameOriginRequest(req({ origin: "not a url", host: "healthos.example" }))).toBe(false);
  });

  it("allows an absent Origin (non-browser client; route auth still applies)", () => {
    expect(isSameOriginRequest(req({ host: "healthos.example" }))).toBe(true);
  });
});

describe("http-guard: JSON body cap", () => {
  it("parses a small body", async () => {
    const res = await readJsonBody<{ a: number }>(
      new Request("https://x.example", { method: "POST", body: JSON.stringify({ a: 1 }) }),
      1024,
    );
    expect(res).toEqual({ ok: true, body: { a: 1 } });
  });

  it("rejects an oversized body by actual bytes, not just the header", async () => {
    const res = await readJsonBody(
      new Request("https://x.example", { method: "POST", body: JSON.stringify({ a: "x".repeat(5000) }) }),
      1024,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(413);
  });

  it("rejects invalid JSON with 400", async () => {
    const res = await readJsonBody(
      new Request("https://x.example", { method: "POST", body: "not json" }),
      1024,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(400);
  });
});

describe("http-guard: rate limiter", () => {
  beforeEach(() => resetRateLimiterForTests());

  it("allows up to the limit, then blocks, then resets after the window", () => {
    const t0 = 1_000_000;
    expect(isRateLimited("k", 3, 60_000, t0)).toBe(false);
    expect(isRateLimited("k", 3, 60_000, t0 + 1)).toBe(false);
    expect(isRateLimited("k", 3, 60_000, t0 + 2)).toBe(false);
    expect(isRateLimited("k", 3, 60_000, t0 + 3)).toBe(true);
    expect(isRateLimited("other", 3, 60_000, t0 + 3)).toBe(false);
    expect(isRateLimited("k", 3, 60_000, t0 + 60_001)).toBe(false);
  });
});

describe("session cookie flags", () => {
  it("session cookie is HttpOnly + SameSite=Lax", () => {
    const cookie = sessionCookie("token-value");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
  });

  it("clear cookie matches the session cookie flags", () => {
    const cookie = clearSessionCookie();
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Expires=Thu, 01 Jan 1970");
  });
});

describe("mutating API routes are guarded", () => {
  it.each([
    "src/app/api/auth/signin/route.ts",
    "src/app/api/auth/register/route.ts",
    "src/app/api/auth/mfa/verify/route.ts",
    "src/app/api/auth/mfa/setup-complete/route.ts",
    "src/app/api/auth/signout/route.ts",
    "src/app/api/voice/transcribe/route.ts",
  ])("%s checks same-origin", (file) => {
    expect(read(file)).toContain("isSameOriginRequest");
  });

  it("credential endpoints are rate limited", () => {
    for (const file of [
      "src/app/api/auth/signin/route.ts",
      "src/app/api/auth/register/route.ts",
      "src/app/api/auth/mfa/verify/route.ts",
    ]) {
      expect(read(file)).toContain("isRateLimited");
    }
  });

  it("MFA secret / backup-code responses are no-store", () => {
    expect(read("src/app/api/auth/mfa/setup-begin/route.ts")).toContain("no-store");
    expect(read("src/app/api/auth/mfa/setup-complete/route.ts")).toContain("no-store");
  });

  it("app error page never renders the raw error message", () => {
    expect(read("src/app/app/error.tsx")).not.toContain("error.message");
  });
});
