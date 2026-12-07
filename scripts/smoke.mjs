// HealthOS Phase 1 smoke harness — local production server, freshly
// seeded dev DB. Fetch matrix (auth chain + export gates + pages) +
// headless-Chromium viewport checks (1440 + 390, no horizontal overflow).
// Run: node scripts/smoke.mjs  (server must be up on :3101)
// Lives in the repo (not /tmp) so a VM restart cannot lose it.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const smokeDir = dirname(fileURLToPath(import.meta.url));
// Stable seed id of the referral document (prisma/seed.ts).
const SEEDED_REFERRAL_DOC_ID = "20000000-0000-0000-0000-000000000001";
const requireHos = createRequire("/home/hatch/workspace/healthos-app/package.json");
const requireCrm = createRequire("/home/hatch/workspace/crm/package.json");
const { authenticator } = requireHos("otplib");
const { chromium } = requireCrm("playwright-core");

const BASE = "http://localhost:3101";
let pass = 0;
let fail = 0;
const results = [];
function check(name, ok, detail = "") {
  results.push(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  if (ok) pass++; else fail++;
}

const jar = new Map();
async function fetchWithCookies(url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  const cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(url, { ...opts, headers, redirect: "manual" });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) {
    for (const part of setCookie.split(/,(?=[^;]+=[^;]+)/)) {
      const m = part.trim().match(/^([^=]+)=([^;]*)/);
      if (m) jar.set(m[1], m[2]);
    }
  }
  return res;
}

async function signIn(email, password) {
  jar.clear();
  const t0 = Date.now();
  const res = await fetchWithCookies(`${BASE}/api/auth/signin`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  signInTimings.push(`${email.split("@")[0]} ${Date.now() - t0}ms (HTTP ${res.status})`);
  const data = await res.json().catch(() => ({}));
  return { res, data };
}
const signInTimings = [];

try {
  // ---------- 1. public pages ----------
  {
    const r = await fetch(`${BASE}/`);
    const t = await r.text();
    check("GET / 200 + HealthOS hero", r.status === 200 && t.includes("One operations system"));
    const r2 = await fetch(`${BASE}/auth/signin`);
    check("GET /auth/signin 200", r2.status === 200);
  }

  // ---------- 2. admin sign-in → forced MFA enrolment ----------
  let adminSecret = "";
  let adminBackup = [];
  {
    const { res, data } = await signIn("admin@maple-grove.demo", "healthos-demo-2026");
    check("admin sign-in 200, needsMfa=false (not yet enrolled)", res.status === 200 && data.needsMfa === false);
    const app = await fetchWithCookies(`${BASE}/app`);
    check("GET /app pre-enrolment 307 to /auth/mfa/setup", app.status === 307 && (app.headers.get("location") || "").includes("/auth/mfa/setup"));
    const exp = await fetchWithCookies(`${BASE}/api/audit/export`);
    check("audit export pre-enrolment 403", exp.status === 403);
    const begin = await fetchWithCookies(`${BASE}/api/auth/mfa/setup-begin`);
    const bdata = await begin.json().catch(() => ({}));
    check("MFA setup-begin 200 + secret + QR", begin.status === 200 && !!bdata.secret && !!bdata.qrCode);
    adminSecret = bdata.secret;
    const bad = await fetchWithCookies(`${BASE}/api/auth/mfa/setup-complete`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: adminSecret, code: "000000" }),
    });
    check("MFA setup-complete wrong code 400", bad.status === 400);
    const good = await fetchWithCookies(`${BASE}/api/auth/mfa/setup-complete`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: adminSecret, code: authenticator.generate(adminSecret) }),
    });
    const gdata = await good.json().catch(() => ({}));
    check("MFA setup-complete good code 200 + 10 backup codes", good.status === 200 && Array.isArray(gdata.backupCodes) && gdata.backupCodes.length === 10);
    adminBackup = gdata.backupCodes || [];
    const app2 = await fetchWithCookies(`${BASE}/app`);
    const app2text = await app2.text();
    check("GET /app post-MFA 200 + live org name", app2.status === 200 && app2text.includes("Maple Grove"));
    const exp2 = await fetchWithCookies(`${BASE}/api/audit/export`);
    const csv = await exp2.text();
    check("audit export post-MFA 200 CSV + header", exp2.status === 200 && csv.startsWith("at,actorId,action,entityType,entityId,before,after"));
  }

  // ---------- 3. backup code use + reuse rejected ----------
  {
    const { res, data } = await signIn("admin@maple-grove.demo", "healthos-demo-2026");
    check("admin re-sign-in needsMfa=true", res.status === 200 && data.needsMfa === true);
    const app = await fetchWithCookies(`${BASE}/app`);
    check("GET /app MFA-pending 307 to /auth/mfa", app.status === 307 && (app.headers.get("location") || "").includes("/auth/mfa"));
    const exp = await fetchWithCookies(`${BASE}/api/audit/export`);
    check("audit export MFA-pending 403", exp.status === 403);
    const code = adminBackup[0];
    const v = await fetchWithCookies(`${BASE}/api/auth/mfa/verify`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }),
    });
    check("backup code verifies 200", v.status === 200);
    const { res: res2 } = await signIn("admin@maple-grove.demo", "healthos-demo-2026");
    check("admin third sign-in ok", res2.status === 200);
    const reuse = await fetchWithCookies(`${BASE}/api/auth/mfa/verify`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }),
    });
    check("backup code reuse rejected 401", reuse.status === 401);
  }

  // ---------- 4. clinician: export 403; unauthenticated: 401 ----------
  {
    const { res } = await signIn("clinician@maple-grove.demo", "healthos-demo-2026");
    check("clinician sign-in 200", res.status === 200);
    const begin = await fetchWithCookies(`${BASE}/api/auth/mfa/setup-begin`);
    const bdata = await begin.json().catch(() => ({}));
    const good = await fetchWithCookies(`${BASE}/api/auth/mfa/setup-complete`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: bdata.secret, code: authenticator.generate(bdata.secret) }),
    });
    check("clinician MFA enrol 200", good.status === 200);
    const exp = await fetchWithCookies(`${BASE}/api/audit/export`);
    check("clinician audit export 403 (no audit.export)", exp.status === 403);
    const unauth = await fetch(`${BASE}/api/audit/export`);
    check("unauthenticated audit export 401", unauth.status === 401);
    const wrong = await signIn("admin@maple-grove.demo", "wrong-password");
    check("wrong password 401", wrong.res.status === 401);
  }

  // ---------- 5. signed-in pages 200 (as admin, fresh verified session) ----------
  let adminCookie = "";
  {
    await signIn("admin@maple-grove.demo", "healthos-demo-2026");
    const v = await fetchWithCookies(`${BASE}/api/auth/mfa/verify`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: authenticator.generate(adminSecret) }),
    });
    check("admin TOTP verify 200", v.status === 200);
    // QA D1 repro, as a smoke step: create a facility through the real
    // service layer (after: { name, kind } round-trips through JSONB)
    // and verify the audit chain — the /app/audit page check below must
    // then show Verified.
    try {
      const out = execFileSync("npx", ["tsx", join(smokeDir, "smoke-facility-audit.ts")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      check("facility create via service + audit chain verifies", /audit chain OK/.test(out), out.trim());
    } catch (e) {
      check("facility create via service + audit chain verifies", false, (e.stdout || e.stderr || e.message || "").trim().slice(0, 300));
    }
    adminCookie = [...jar.entries()].map(([k, val]) => `${k}=${val}`).join("; ");
    for (const p of ["/app", "/app/tasks", "/app/facilities", "/app/locations", "/app/departments", "/app/organizations", "/app/audit", "/app/settings", "/app/clinics", "/app/ltc", "/app/inbox", "/app/documents", "/app/documents/new", "/app/workflows", "/app/notifications"]) {
      const r = await fetchWithCookies(`${BASE}${p}`);
      const t = await r.text();
      check(`GET ${p} 200`, r.status === 200, r.status === 200 ? "" : `got ${r.status}`);
      if (p === "/app/tasks") check("tasks page lists seeded task", t.includes("Review morning observation notes"));
      if (p === "/app/facilities") check("facilities page lists Maple Grove LTC", t.includes("Maple Grove LTC"));
      if (p === "/app/audit") check("audit page shows chain verified", t.includes("Chain verified"));
      if (p === "/app/inbox") check("inbox lists seeded communication + task", t.includes("Family called about a referral") && t.includes("Review morning observation notes"));
      if (p === "/app/inbox") check("inbox rows carry Create follow-up task + Toronto time (9:41 a.m.)", t.includes("Create follow-up task") && t.includes("9:41:00 a.m.") && !t.includes("2:41:00 p.m."));
      if (p === "/app/documents") check("documents list shows seeded referral + retention", t.includes("Referral letter — cardiology") && t.includes("Keep until"));
      if (p === "/app/documents/new") check("upload page shows storage-not-set-up state (no bucket locally)", t.includes("Document storage is not set up yet"));
      if (p === "/app/workflows") check("workflows list shows Referral intake template + running instance", t.includes("Referral intake") && t.includes("Running"));
      if (p === "/app/notifications") check("notifications page shows admin has nothing unread (seeded notes belong to other users)", t.includes("Nothing unread"));
    }
    // Phase 2 detail pages: seeded referral document (needs-review flow
    // visible) + its auto-started workflow instance.
    {
      const d = await fetchWithCookies(`${BASE}/app/documents/${SEEDED_REFERRAL_DOC_ID}`);
      const dt = await d.text();
      check("GET /app/documents/[id] 200 + extracted fields + local-engine label", d.status === 200 && dt.includes("What the system read") && dt.includes("Processed locally"));
      check("doc detail has Create follow-up task form (D1)", dt.includes("Create follow-up task") && dt.includes('name="relatedEntityType" value="document"') && dt.includes(`name="relatedEntityId" value="${SEEDED_REFERRAL_DOC_ID}"`));
      // Fix round: seeded vaccine-fridge task — Audit history agrees
      // with History (task.created + task.escalated), and the task
      // detail page links to the prefilled follow-up form.
      const vf = await fetchWithCookies(`${BASE}/app/tasks/10000000-0000-0000-0000-000000000005`);
      const vft = await vf.text();
      check("vaccine-fridge task Audit history has task.created + task.escalated", vf.status === 200 && vft.includes("task.created") && vft.includes("task.escalated"));
      check("task detail has Create follow-up task link", vft.includes("Create follow-up task"));
      const wf = await fetchWithCookies(`${BASE}/app/workflows`);
      const wft = await wf.text();
      check("workflows page links a running instance", wft.includes("/app/workflows/"));
    }
    // Reception has a seeded notification — sign in as reception, enrol
    // MFA, and confirm the notification renders (pointer text only).
    {
      const { res } = await signIn("reception@maple-grove.demo", "healthos-demo-2026");
      check("reception sign-in 200", res.status === 200);
      const rbegin = await fetchWithCookies(`${BASE}/api/auth/mfa/setup-begin`);
      const rbdata = await rbegin.json().catch(() => ({}));
      const rgood = await fetchWithCookies(`${BASE}/api/auth/mfa/setup-complete`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret: rbdata.secret, code: authenticator.generate(rbdata.secret) }),
      });
      check("reception MFA enrol 200", rgood.status === 200);
      const rn = await fetchWithCookies(`${BASE}/app/notifications`);
      const rnt = await rn.text();
      check("reception notifications list shows seeded notification", rn.status === 200 && rnt.includes("2 tasks are open at Riverside Clinic"));
      // Fix round: Reception sees the workflow permission boundary
      // (who can start/advance), not the controls.
      const rw = await fetchWithCookies(`${BASE}/app/workflows`);
      const rwt = await rw.text();
      check("workflows list (reception) names who can start + no start button", rw.status === 200 && rwt.includes("Starting an instance needs the Facility Manager or Organization Admin role") && !rwt.includes(">Start an instance<"));
      // Back to admin for the remaining checks.
      await signIn("admin@maple-grove.demo", "healthos-demo-2026");
      await fetchWithCookies(`${BASE}/api/auth/mfa/verify`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: authenticator.generate(adminSecret) }),
      });
      adminCookie = [...jar.entries()].map(([k, val]) => `${k}=${val}`).join("; ");
    }
    const d = await fetchWithCookies(`${BASE}/app/tasks/10000000-0000-0000-0000-000000000001`);
    const dt = await d.text();
    check("GET /app/tasks/[id] 200 + history", d.status === 200 && dt.includes("History"));
  }

  // ---------- 6. browser viewport checks (1440 + 390) ----------
  {
    const browser = await chromium.launch({
      executablePath: "/home/hatch/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
      args: ["--no-sandbox"],
    });
    const context = await browser.newContext();
    const cookies = adminCookie.split("; ").map((c) => {
      const [name, value] = c.split("=");
      return { name, value, domain: "localhost", path: "/" };
    });
    await context.addCookies(cookies);
    for (const [label, width] of [["desktop", 1440], ["phone", 390]]) {
      const page = await context.newPage();
      await page.setViewportSize({ width, height: 844 });
      for (const path of ["/", "/auth/signin", "/app", "/app/tasks", "/app/facilities", "/app/audit", "/app/inbox", "/app/documents", "/app/workflows", "/app/notifications"]) {
        await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
        const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
        check(`viewport ${label} ${path}: no horizontal overflow`, m.sw <= m.iw, `scrollWidth=${m.sw} innerWidth=${m.iw}`);
      }
      await page.close();
    }
    await browser.close();
  }
} catch (e) {
  check(`harness error: ${e.message}`, false);
}

console.log(`\n${results.join("\n")}\n\nSign-in latency (HTTP, this VM): ${signInTimings.join(" | ") || "n/a"}\n\nSMOKE: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
