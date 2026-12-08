// HealthOS Phase 6 smoke probe — full regression across ALL phases on a
// local production build against a freshly seeded dev DB.
// Run: npx tsx scripts/smoke-phase6-setup.ts   (inserts the probe referral
//        letter through the real service path — see D-2; run once per
//        FRESHLY CREATED dev DB: drop/recreate, migrate, seed, then
//        setup. A re-seed of a DB a smoke run already touched fails
//        the seed self-check on the leftover probe rows — the seed
//        never deletes documents, tasks or workflow instances.)
//      DEMO_PASSWORD=<demo password> node scripts/smoke-phase6.mjs
// Server must be up on :3101 (npm run build && DATABASE_URL=<dev db> npm start -p 3101).
// Uses the worktree's own otplib + playwright-core (installed --no-save)
// and the Playwright chromium already in ~/.cache/ms-playwright.
// Lives in the repo (not /tmp) so a VM restart cannot lose it.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const requireHere = createRequire(join(here, "..", "package.json"));
const { authenticator } = requireHere("otplib");
const { chromium } = requireHere("playwright-core");

const BASE = process.env.SMOKE_BASE || "http://localhost:3101";
const PASSWORD = process.env.DEMO_PASSWORD;
if (!PASSWORD) {
  console.error("DEMO_PASSWORD is required (read it from QUALITY-BAR.md; never print it).");
  process.exit(2);
}

let pass = 0;
let fail = 0;
const results = [];
function check(name, ok, detail = "") {
  results.push(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  if (ok) pass++;
  else fail++;
}

// ---------- fetch session handling (one cookie jar per user) ----------
function makeJar() {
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
  return { jar, fetchWithCookies };
}

const secrets = {}; // email -> totp secret (enrolled by this probe)
const sessions = {}; // email -> { jar, fetchWithCookies }

async function signIn(email) {
  const s = makeJar();
  sessions[email] = s;
  const res = await s.fetchWithCookies(`${BASE}/api/auth/signin`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status !== 200) return { ok: false, status: res.status, data };
  if (data.needsMfa === false) {
    // Not enrolled yet — enrol now.
    const begin = await s.fetchWithCookies(`${BASE}/api/auth/mfa/setup-begin`);
    const bdata = await begin.json().catch(() => ({}));
    if (begin.status !== 200 || !bdata.secret) return { ok: false, status: begin.status, data: bdata };
    secrets[email] = bdata.secret;
    const good = await s.fetchWithCookies(`${BASE}/api/auth/mfa/setup-complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: bdata.secret, code: authenticator.generate(bdata.secret) }),
    });
    if (good.status !== 200) return { ok: false, status: good.status, data: await good.json().catch(() => ({})) };
    return { ok: true, enrolled: true };
  }
  // Enrolled — verify TOTP.
  const v = await s.fetchWithCookies(`${BASE}/api/auth/mfa/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: authenticator.generate(secrets[email]) }),
  });
  return { ok: v.status === 200, status: v.status };
}

async function getPage(email, path) {
  const s = sessions[email];
  const r = await s.fetchWithCookies(`${BASE}${path}`);
  return { status: r.status, text: await r.text(), location: r.headers.get("location") || "" };
}

function cookiesFor(email) {
  const s = sessions[email];
  return [...s.jar.entries()].map(([name, value]) => ({ name, value, domain: "localhost", path: "/" }));
}

const ADMIN = "admin@maple-grove.demo";
const MANAGER = "manager@maple-grove.demo";
const CLINICIAN = "clinician@maple-grove.demo";
const CARE = "carestaff@maple-grove.demo";
const AUDITOR = "auditor@maple-grove.demo";
const RECEPTION = "reception@maple-grove.demo";
const DERM_DOC = "20000000-0000-0000-0000-000000000004";
// Synthetic verified referral letter inserted by
// scripts/smoke-phase6-setup.ts through the real service path
// (processDocument + verify-all-fields + confirmDocument), so the
// "Referral intake" instance is auto-started and linked — the close
// gate genuinely engages. A letter inserted by hand (SQL) bypasses
// the auto-start, leaves the referral with no linked instance, and
// the close check passes vacuously (D-2). The seeded dermatology
// letter can never become a referral (thin letter, no referral
// classification — D2 Phase 3 QA), so it must NOT be used for that flow.
const PROBE_DOC_ID = process.env.PROBE_DOC_ID || "a0000000-0000-0000-0000-000000000001";
const PROBE_NOTE = "Phase 6 probe observation — fall flag, recorded by care staff";

let browser;
async function newPageAs(email, width = 1440) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  await ctx.addCookies(cookiesFor(email));
  return { ctx, page: await ctx.newPage() };
}

// ActionForm shows the action's message inline but does NOT refresh the
// surrounding server-rendered page — reload to see the new state.
async function reload(page) {
  await page.reload({ waitUntil: "networkidle" });
}
async function clickAndReload(page, roleName, exact = false) {
  const btn = page.getByRole("button", { name: roleName, exact });
  if ((await btn.count()) === 0) return false;
  await btn.first().click();
  await page.waitForLoadState("networkidle");
  await reload(page);
  return true;
}

// Post-action reads are unreliable immediately after networkidle: the
// route refresh that carries the new state lands a beat later, and a
// reload can briefly serve the pre-action render. Poll for the expected
// state instead of trusting a single read.
async function waitHas(page, text, timeout = 15000) {
  try {
    await page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout });
    return true;
  } catch {
    return false;
  }
}
async function waitGone(page, text, timeout = 15000) {
  try {
    await page.waitForFunction((t) => !document.body.innerText.includes(t), text, { timeout });
    return true;
  } catch {
    return false;
  }
}
async function waitButtonCount(page, roleName, expected, timeout = 15000) {
  try {
    await page.waitForFunction(
      ({ name, n }) =>
        [...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === name).length === n,
      { name: roleName, n: expected },
      { timeout },
    );
    return true;
  } catch {
    return false;
  }
}
async function waitRe(page, pattern, flags = "i", timeout = 15000) {
  try {
    await page.waitForFunction(
      ({ p, f }) => new RegExp(p, f).test(document.body.innerText),
      { p: pattern.source, f: flags },
      { timeout },
    );
    return true;
  } catch {
    return false;
  }
}

try {
  // ---------- 1. public pages ----------
  {
    const r = await fetch(`${BASE}/`);
    const t = await r.text();
    check("GET / 200 + HealthOS hero", r.status === 200 && t.includes("One operations system"));
    const r2 = await fetch(`${BASE}/auth/signin`);
    check("GET /auth/signin 200", r2.status === 200);
  }

  // ---------- 2. auth matrix: sign-in + MFA for every role ----------
  for (const email of [ADMIN, MANAGER, CLINICIAN, CARE, AUDITOR, RECEPTION]) {
    const s = await signIn(email);
    check(`sign-in + MFA ${email}`, s.ok, s.ok ? (s.enrolled ? "enrolled just now" : "TOTP verified") : `HTTP ${s.status}`);
  }
  {
    const s = makeJar();
    const bad = await s.fetchWithCookies(`${BASE}/api/auth/signin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: ADMIN, password: "wrong-password" }),
    });
    check("wrong password 401", bad.status === 401);
    const unauth = await fetch(`${BASE}/api/audit/export`);
    check("unauthenticated audit export 401", unauth.status === 401);
  }
  {
    const exp = await sessions[CLINICIAN].fetchWithCookies(`${BASE}/api/audit/export`);
    check("clinician audit export 403 (no audit.export)", exp.status === 403);
    const expA = await sessions[ADMIN].fetchWithCookies(`${BASE}/api/audit/export`);
    const csv = await expA.text();
    check("admin audit export 200 CSV + header", expA.status === 200 && csv.startsWith("at,actorId,action,entityType,entityId,before,after"));
  }

  // ---------- 3. dashboard + signed-in pages 200 (admin) ----------
  {
    const d = await getPage(ADMIN, "/app");
    check("dashboard 200 + org + facilities", d.status === 200 && d.text.includes("Maple Grove") && d.text.includes("Riverside"));
    check("dashboard shows seeded tasks", d.text.includes("Check vaccine fridge temperature log") && d.text.includes("Open tasks"));
    for (const p of ["/app/tasks", "/app/inbox", "/app/documents", "/app/documents/new", "/app/workflows", "/app/notifications", "/app/audit", "/app/clinics", "/app/ltc", "/app/reports", "/app/integrations", "/app/voice", "/app/settings", "/app/facilities", "/app/locations", "/app/departments", "/app/organizations"]) {
      const r = await getPage(ADMIN, p);
      check(`GET ${p} 200`, r.status === 200, r.status === 200 ? "" : `got ${r.status}`);
    }
    const up = await getPage(ADMIN, "/app/documents/new");
    check("upload page shows storage-not-set-up state (no bucket locally)", up.text.includes("Document storage is not set up yet"));
    const au = await getPage(ADMIN, "/app/audit");
    check("audit page shows chain verified", au.text.includes("Chain verified"));
    const inb = await getPage(ADMIN, "/app/inbox");
    check("inbox lists seeded communication + task", inb.text.includes("Family called about a referral") && inb.text.includes("Review morning observation notes"));
    const doc = await getPage(ADMIN, "/app/documents");
    check("documents list shows seeded referral + retention", doc.text.includes("Referral letter — cardiology") && doc.text.includes("Keep until"));
  }

  // ---------- browser flows ----------
  browser = await chromium.launch({
    executablePath: "/home/hatch/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
    args: ["--no-sandbox"],
  });

  // ---------- 4. documents: thin letter — verify -> file -> gate holds (admin) ----------
  // The dermatology letter is deliberately thin (64% classification):
  // a human verifies + files it, and the D2 gate must say plainly that
  // no referral record can be created from it. It must NOT become a
  // referral — that flow uses the synthetic probe letter below.
  {
    const { ctx, page } = await newPageAs(ADMIN);
    await page.goto(`${BASE}/app/documents/${DERM_DOC}`, { waitUntil: "networkidle" });
    let body = await page.textContent("body");
    check("dermatology letter needs review", body.includes("Referral letter — dermatology (thin)"));
    // Verify every extracted field, then confirm, then file. After each
    // click, poll until the button count actually drops — an immediate
    // read can still show the pre-action render.
    for (let i = 0; i < 6; i++) {
      const before = await page.getByRole("button", { name: "Verify this field" }).count();
      if (before === 0) break;
      await page.getByRole("button", { name: "Verify this field" }).first().click();
      await page.waitForLoadState("networkidle");
      await waitButtonCount(page, "Verify this field", before - 1);
    }
    if (await page.getByRole("button", { name: "Confirm and continue" }).count()) {
      await page.getByRole("button", { name: "Confirm and continue" }).first().click();
      await page.waitForLoadState("networkidle");
      await waitButtonCount(page, "File this document", 1);
    }
    if (await page.getByRole("button", { name: "File this document" }).count()) {
      await page.getByRole("button", { name: "File this document" }).first().click();
      await page.waitForLoadState("networkidle");
      await waitHas(page, "Filed");
      await waitButtonCount(page, "File this document", 0);
    }
    body = await page.textContent("body");
    check(
      "thin letter filed (Filed pill, File button gone)",
      body.includes("Filed") && (await page.getByRole("button", { name: "File this document" }).count()) === 0,
      "filed state not reached",
    );
    await waitHas(page, "verified without a referral classification");
    body = await page.textContent("body");
    check(
      "thin-letter gate holds (plain-words: no referral record possible)",
      body.includes("verified without a referral classification"),
      "D2 gate note not shown",
    );
    await ctx.close();
  }

  // ---------- 4b. referral create from a verified referral letter (admin) ----------
  let newReferralUrl = "";
  {
    const { ctx, page } = await newPageAs(ADMIN);
    await page.goto(`${BASE}/app/documents/${PROBE_DOC_ID}`, { waitUntil: "networkidle" });
    let body = await page.textContent("body");
    check("probe referral letter opens + offers create-referral form", body.includes("Referral letter — probe") && (await page.locator("#ref-reason").count()) === 1);
    const reason = page.locator("#ref-reason");
    if (await reason.count()) {
      await page.locator("#ref-patient").fill("Phase 6 Probe Patient");
      await page.locator("#ref-referredTo").fill("Dr. Probe — Dermatology");
      await reason.fill("Phase 6 probe — dermatology referral");
      await page.locator("#ref-date").fill("2026-12-06");
      await page.getByRole("button", { name: "Create referral record" }).click();
      await page.waitForLoadState("networkidle");
      // The create action returns okState, it does NOT redirect — the
      // doc page shows the referral link (D-2). Wait briefly for a
      // navigation in case one ever lands, then fall back to the link.
      try {
        await page.waitForURL("**/app/clinics/referrals/*", { timeout: 5000 });
      } catch {
        await reload(page);
      }
      if (/\/app\/clinics\/referrals\/[0-9a-f-]+/.test(page.url())) {
        newReferralUrl = page.url();
        body = await page.textContent("body");
      } else {
        body = await page.textContent("body");
        const link = await page.locator('a[href*="/app/clinics/referrals/"]').first().getAttribute("href").catch(() => null);
        newReferralUrl = link ? `${BASE}${link}` : "";
      }
      check("referral record created from verified letter", !!newReferralUrl && /REF-/.test(body), newReferralUrl);
    } else {
      check("referral record created from verified letter", false, "create-referral form not shown");
    }
    await ctx.close();
  }

  // Referral close gate: refuse (no follow-up) -> record follow-up -> task done -> close.
  if (newReferralUrl) {
    const { ctx, page } = await newPageAs(ADMIN);
    await page.goto(newReferralUrl, { waitUntil: "networkidle" });
    let body = await page.textContent("body");
    check("new referral page shows patient + routine SLA", body.includes("Phase 6 Probe Patient") && /14 days|Due Dec/i.test(body));
    // D-2: the close gate only engages when a running "Referral
    // intake" instance is linked — if the probe letter had been set
    // up by hand, this line would be absent and the close check
    // below would pass vacuously. Fail here instead.
    check("referral links its running Referral intake instance (gate engaged)", body.includes("Referral intake") && body.includes("running"), "no linked workflow on the referral page");
    await page.getByRole("button", { name: "Mark referral complete" }).click();
    await page.waitForLoadState("networkidle");
    await waitHas(page, "Close is blocked — record at least one follow-up first");
    body = await page.textContent("body");
    check("close gate refuses with no follow-up", body.includes("Close is blocked — record at least one follow-up first"), "refusal mentions follow-up");
    await page.locator("#fu-note").fill("Phase 6 probe — called the dermatology office");
    await page.getByRole("button", { name: "Record follow-up" }).click();
    await page.waitForLoadState("networkidle");
    // Poll for the NOTE text itself — the type label ("Called the specialist's
    // office") is a select option on the form and matches even before saving.
    await waitHas(page, "Phase 6 probe — called the dermatology office");
    body = await page.textContent("body");
    check("follow-up note recorded", body.includes("Phase 6 probe — called the dermatology office"));
    // The follow-up form records a note only — the follow-up TASK is created
    // via the "Create follow-up task" link (task-new, linked to the referral).
    const createTaskLink = page.getByRole("link", { name: "Create follow-up task" });
    if (await createTaskLink.count()) {
      await createTaskLink.first().click();
      await page.waitForLoadState("networkidle");
      await page.locator("#task-title").fill("Call the dermatology office — probe referral");
      const fac = page.locator("#task-facility");
      if (await fac.count()) await fac.selectOption({ label: "Riverside Clinic" }).catch(() => {});
      const asg = page.locator("#task-assignee");
      if (await asg.count()) {
        const opts = await asg.locator("option").all();
        for (const o of opts) {
          const v = await o.getAttribute("value");
          if (v) { await asg.selectOption(v); break; }
        }
      }
      await page.getByRole("button", { name: "Add task" }).click();
      await page.waitForLoadState("networkidle");
      try { await page.waitForURL("**/app/tasks**", { timeout: 10000 }); } catch {}
      await ctx.close();
    } else {
      check("follow-up task created + linked to referral", false, "no Create follow-up task link");
      await ctx.close();
    }
    // Verify + close in a FRESH browser context: the first context's second
    // load of the referral page kept serving its pre-task render (browser /
    // route cache), so the task list never appeared there even though the
    // task exists and the server renders it fresh (proven by fresh-context
    // loads). A fresh context has an empty cache — it reads what a user
    // opening the page would see.
    const fresh = await newPageAs(ADMIN);
    const fpage = fresh.page;
    await fpage.goto(newReferralUrl, { waitUntil: "networkidle" });
    // The task list streams in after the shell — wait for its Mark done
    // button (locator auto-wait) rather than polling innerText alone.
    await fpage.getByRole("button", { name: "Mark done" }).first().waitFor({ timeout: 15000 }).catch(() => {});
    body = await fpage.textContent("body");
    console.log(`DIAG referral-task title present=${body.includes("Call the dermatology office — probe referral")} markDone=${await fpage.getByRole("button", { name: "Mark done" }).count()} url=${fpage.url()}`);
    check("follow-up task created + linked to referral", body.includes("Call the dermatology office — probe referral"));
    // Close must now refuse while the follow-up task is open.
    await fpage.getByRole("button", { name: "Mark referral complete" }).click();
    await fpage.waitForLoadState("networkidle");
    await waitHas(fpage, "Close is blocked — 1 of 1 follow-up task is still open");
    body = await fpage.textContent("body");
    check("close gate refuses while follow-up task open", body.includes("Close is blocked — 1 of 1 follow-up task is still open"), "open-task refusal");
    const doneBtn = fpage.getByRole("button", { name: "Mark done" });
    if (await doneBtn.count()) {
      await doneBtn.first().click();
      await fpage.waitForLoadState("networkidle");
      // ActionForm does not refresh the page — reload to read the
      // persisted state (the transition now revalidates the linked
      // referral page, so the reload renders fresh).
      await reload(fpage);
    }
    await fpage.getByRole("button", { name: "Mark referral complete" }).click();
    await fpage.waitForLoadState("networkidle");
    await waitHas(fpage, "Referral completed");
    // ActionForm does not refresh the page — reload to read the persisted state.
    await reload(fpage);
    body = await fpage.textContent("body");
    if (!body.includes("This referral is completed")) {
      await reload(fpage);
      body = await fpage.textContent("body");
    }
    check(
      "referral closes once follow-up done + task done",
      body.includes("This referral is completed") && (await fpage.getByRole("button", { name: "Mark referral complete" }).count()) === 0,
      "completed state shown after reload",
    );
    // D-4: the follow-up task links back to its referral. From the
    // completed referral page, open the task via its title link, then
    // follow "Back to referral" and land on the referral again.
    const taskLink = fpage.getByRole("link", { name: "Call the dermatology office — probe referral" });
    if (await taskLink.count()) {
      await taskLink.first().click();
      await fpage.waitForLoadState("networkidle");
      await fpage.waitForURL("**/app/tasks/*", { timeout: 10000 });
      const tBody = await fpage.textContent("body");
      const backHref = await fpage.getByRole("link", { name: "Back to referral" }).first().getAttribute("href").catch(() => null);
      check("referral-linked task detail shows Back to referral", tBody.includes("Back to referral") && !!backHref && backHref.includes("/app/clinics/referrals/"), backHref || "no back-link");
      if (backHref) {
        await fpage.getByRole("link", { name: "Back to referral" }).first().click();
        await fpage.waitForLoadState("networkidle");
        await fpage.waitForURL("**/app/clinics/referrals/*", { timeout: 10000 });
        const rBody = await fpage.textContent("body");
        check("Back to referral navigates to the referral", fpage.url() === newReferralUrl && rBody.includes("This referral is completed"), fpage.url());
      } else {
        check("Back to referral navigates to the referral", false, "no back-link to click");
      }
    } else {
      check("referral-linked task detail shows Back to referral", false, "no task title link on referral page");
      check("Back to referral navigates to the referral", false, "no task title link on referral page");
    }
    await fresh.ctx.close();
  } else {
    check("referral close gate (skipped — no referral)", false, "no referral URL");
  }

  // ---------- 5. workflow: start instance + advance (manager) ----------
  {
    const { ctx, page } = await newPageAs(MANAGER);
    await page.goto(`${BASE}/app/workflows`, { waitUntil: "networkidle" });
    let body = await page.textContent("body");
    check("workflows list shows Referral intake template", body.includes("Referral intake"));
    // Start an instance of "Observation follow-up" (LTC) at Maple Grove LTC.
    const card = page.locator("li", { hasText: "Observation follow-up" }).first();
    const facSelect = card.locator("select[name='facilityId']");
    if (await facSelect.count()) {
      await facSelect.selectOption({ label: "Maple Grove LTC" });
      await card.getByRole("button", { name: "Start an instance" }).click();
      await page.waitForLoadState("networkidle");
      await reload(page);
      body = await page.textContent("body");
      check("workflow instance started (manager)", /Running/.test(body), "instance list shows Running");
      const instLink = await page.locator('a[href*="/app/workflows/"]').last().getAttribute("href").catch(() => null);
      if (instLink) {
        await page.goto(`${BASE}${instLink}`, { waitUntil: "networkidle" });
        const adv = page.getByRole("button", { name: "Advance to next step" });
        if (await adv.count()) {
          await adv.first().click();
          await page.waitForLoadState("networkidle");
          await reload(page);
          body = await page.textContent("body");
          check("workflow advances a step", /step 2|Step 2|acknowledged/i.test(body), "step advanced");
        } else {
          check("workflow advances a step", false, "no Advance button on instance page");
        }
      } else {
        check("workflow advances a step", false, "no instance link found");
      }
    } else {
      check("workflow instance started (manager)", false, "no start form on template card");
    }
    await ctx.close();
  }

  // ---------- 6. tasks: create via /app/tasks/new + list (manager) ----------
  {
    const { ctx, page } = await newPageAs(MANAGER);
    await page.goto(`${BASE}/app/tasks/new`, { waitUntil: "networkidle" });
    await page.locator("#task-title").fill("Phase 6 probe task — check the night fridge log");
    await page.locator("#task-facility").selectOption({ label: "Maple Grove LTC" });
    await page.getByRole("button", { name: "Add task" }).click();
    await page.waitForURL("**/app/tasks", { timeout: 15000 });
    await page.waitForLoadState("networkidle");
    const body = await page.textContent("body");
    check("task created via form + listed", body.includes("Phase 6 probe task"), "task appears on list after redirect");
    await ctx.close();
  }

  // ---------- 7. notifications: reception sees seeded notification ----------
  {
    const { ctx, page } = await newPageAs(RECEPTION);
    await page.goto(`${BASE}/app/notifications`, { waitUntil: "networkidle" });
    const body = await page.textContent("body");
    check("reception notifications show seeded note (pointer-only)", body.includes("2 tasks are open at Riverside Clinic"));
    await ctx.close();
  }

  // ---------- 8. audit filters (admin) ----------
  {
    const { ctx, page } = await newPageAs(ADMIN);
    await page.goto(`${BASE}/app/audit`, { waitUntil: "networkidle" });
    const body = await page.textContent("body");
    check("audit page chain verified + events listed", body.includes("Chain verified") && /audit|task\.created/i.test(body));
    await ctx.close();
  }

  // ---------- 9. observation wizard + review gate + close gate ----------
  let probeObsUrl = "";
  {
    const { ctx, page } = await newPageAs(CARE);
    await page.goto(`${BASE}/app/ltc/observations/new`, { waitUntil: "networkidle" });
    await page.locator("#wiz-resident").selectOption("70000000-0000-0000-0000-000000000001");
    await page.getByRole("button", { name: "Mobility", exact: true }).click();
    // "Fall" is both a topic and a flag — the flag is the second button.
    await page.getByRole("button", { name: "Fall", exact: true }).nth(1).click();
    await page.locator("#wiz-note").fill(PROBE_NOTE);
    await page.getByRole("button", { name: "Check it →" }).click();
    await page.getByRole("button", { name: "Looks right — continue →" }).click();
    await page.getByLabel("Create a follow-up task for this observation").check();
    await page.locator("#wiz-title").fill("Phase 6 probe — check resident every 2 hours");
    const assignee = page.locator("#wiz-assignee");
    const opts = await assignee.locator("option").all();
    if (opts.length > 1) await assignee.selectOption({ index: 1 });
    await page.getByRole("button", { name: "Save observation" }).click();
    await page.waitForLoadState("networkidle");
    await waitHas(page, "Observation saved");
    await waitHas(page, "follow-up task was created");
    const body = await page.textContent("body");
    check("observation wizard saves flagged observation + follow-up task", body.includes("Observation saved") && body.includes("follow-up task was created"));
    await ctx.close();
  }
  {
    // Find the new observation by its unique note text.
    const { ctx, page } = await newPageAs(MANAGER);
    await page.goto(`${BASE}/app/ltc`, { waitUntil: "networkidle" });
    const hrefs = await page.$$eval('a[href*="/app/ltc/observations/"]', (as) => [...new Set(as.map((a) => a.getAttribute("href")))]);
    for (const h of hrefs) {
      await page.goto(`${BASE}${h}`, { waitUntil: "networkidle" });
      const b = await page.textContent("body");
      if (b.includes(PROBE_NOTE)) { probeObsUrl = `${BASE}${h}`; break; }
    }
    check("probe observation found in LTC list by note text", !!probeObsUrl, probeObsUrl);
    await ctx.close();
  }
  if (probeObsUrl) {
    // Review gate: care staff cannot review.
    const { ctx, page } = await newPageAs(CARE);
    await page.goto(probeObsUrl, { waitUntil: "networkidle" });
    const body = await page.textContent("body");
    check("review gate refuses care staff (no Save review)", !(await page.getByRole("button", { name: "Save review" }).count()), body.includes("Only a Facility Manager") ? "manager-only note shown" : "");
    await ctx.close();
    // Manager reviews no-action (with reason), then close gate.
    const m = await newPageAs(MANAGER);
    await m.page.goto(probeObsUrl, { waitUntil: "networkidle" });
    await m.page.locator("#rev-decision").selectOption("no-action");
    await m.page.locator("#rev-note").fill("Phase 6 probe — no action needed, eating normally at dinner");
    await m.page.getByRole("button", { name: "Save review" }).click();
    await m.page.waitForLoadState("networkidle");
    await waitHas(m.page, "Reviewed");
    await waitHas(m.page, "no action needed");
    let b2 = await m.page.textContent("body");
    check("manager review no-action saves", /Reviewed/.test(b2) && b2.includes("no action needed"));
    await m.page.getByRole("button", { name: "Mark observation closed" }).click();
    await m.page.waitForLoadState("networkidle");
    await waitHas(m.page, "Close is blocked — 1 of 1 follow-up task is still open");
    b2 = await m.page.textContent("body");
    const refused = /still open|1 of 1|open task/i.test(b2);
    check("close gate refuses while follow-up task open", refused, refused ? "" : "close did not refuse (see behaviour note)");
    const doneBtn = m.page.getByRole("button", { name: "Mark done" });
    if (await doneBtn.count()) {
      await doneBtn.first().click();
      await m.page.waitForLoadState("networkidle");
      // ActionForm does not refresh the page — reload to read the persisted
      // state (the transition revalidates the linked observation page).
      await reload(m.page);
    }
    await m.page.goto(probeObsUrl, { waitUntil: "networkidle" });
    const closeBtn = m.page.getByRole("button", { name: "Mark observation closed" });
    if (await closeBtn.count()) {
      await closeBtn.first().click();
      await m.page.waitForLoadState("networkidle");
      await waitHas(m.page, "Closed");
      // ActionForm does not refresh — reload to read the persisted state.
      await reload(m.page);
    }
    b2 = await m.page.textContent("body");
    check("observation closes once task done", /Closed/.test(b2), "closed state shown");
    await m.ctx.close();
  } else {
    check("observation review/close gates (skipped — no observation)", false, "probe observation not found");
  }

  // ---------- 10. handover: compile -> ack x5 -> sign both -> locked ----------
  let handoverUrl = "";
  {
    const { ctx, page } = await newPageAs(MANAGER);
    await page.goto(`${BASE}/app/ltc/handovers/new`, { waitUntil: "networkidle" });
    await page.locator("#hov-facility").selectOption({ label: "Maple Grove LTC" });
    const tomorrow = new Date(Date.now() + 86400000);
    const ymd = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
    await page.locator("#hov-date").fill(ymd);
    await page.locator("#hov-shift").selectOption("day");
    await page.locator("#hov-note").fill("Phase 6 probe handover");
    await page.getByRole("button", { name: "Compile handover" }).click();
    await page.waitForLoadState("networkidle");
    // Compile redirects to the new handover's detail page. NOTE: a glob like
    // "**/app/ltc/handovers/*" also matches the /new form page itself, so it
    // returns immediately — use a predicate on the UUID-shaped detail URL.
    try {
      await page.waitForURL((url) => /\/app\/ltc\/handovers\/[0-9a-f-]{36}$/.test(url.href), { timeout: 15000 });
    } catch {
      await reload(page);
    }
    if (/\/app\/ltc\/handovers\/[0-9a-f-]+/.test(page.url())) handoverUrl = page.url();
    await waitHas(page, "Compiled");
    let body = await page.textContent("body");
    check("handover compiled (5 fixed items)", /Compiled/.test(body) && body.includes("Phase 6 probe handover"), handoverUrl);
    await ctx.close();
  }
  if (handoverUrl) {
    const { ctx, page } = await newPageAs(CARE);
    await page.goto(handoverUrl, { waitUntil: "networkidle" });
    // Ack until no "I read this" button remains (max 10 attempts — the count
    // of buttons is the reliable signal; the "Acknowledged by" text
    // over-counts because it also renders in summary lines). After every
    // reload, wait for the ack list itself to render (the 5th item's title)
    // before counting — count() returns 0 instantly on a half-streamed page
    // and would break the loop early with items still unacked.
    const ackListReady = () =>
      page.getByText("I checked the medication-round list").waitFor({ timeout: 10000 }).catch(() => {});
    await ackListReady();
    for (let i = 0; i < 10; i++) {
      const n = await page.getByRole("button", { name: "I read this" }).count();
      if (n === 0) break;
      await page.getByRole("button", { name: "I read this" }).first().click();
      await page.waitForLoadState("networkidle");
      // Ack does not reliably re-render the list in place — reload per item.
      await reload(page);
      await ackListReady();
    }
    await reload(page);
    await ackListReady();
    let body = await page.textContent("body");
    const remaining = await page.getByRole("button", { name: "I read this" }).count();
    check("incoming shift acknowledged all 5 items", remaining === 0, `${remaining} ack button(s) left; ${(body.match(/Acknowledged by/g) || []).length} ack lines shown`);
    await ctx.close();
    const mg = await newPageAs(MANAGER);
    await mg.page.goto(handoverUrl, { waitUntil: "networkidle" });
    await mg.page.getByRole("button", { name: "Sign as outgoing shift" }).click();
    await mg.page.waitForLoadState("networkidle");
    await reload(mg.page);
    body = await mg.page.textContent("body");
    // The sign action revalidates the detail path, but the first reload can
    // still serve the pre-sign render — one more reload before judging.
    if (!body.includes("Outgoing shift signed")) {
      await reload(mg.page);
      body = await mg.page.textContent("body");
    }
    // "Not signed yet" also renders in the summary card, so its count is not
    // a reliable signal — the definitive mark is the signed line itself.
    check("outgoing signature recorded", body.includes("Outgoing shift signed"), "outgoing signer shown");
    await mg.ctx.close();
    const cs = await newPageAs(CARE);
    await cs.page.goto(handoverUrl, { waitUntil: "networkidle" });
    // Wait for the sign-off card to stream in before judging the button state.
    await cs.page.getByText("Sign-off", { exact: true }).waitFor({ timeout: 10000 }).catch(() => {});
    const signIn = cs.page.getByRole("button", { name: "Sign as incoming shift" });
    // The button renders DISABLED (plain <button>, not a form) until all 5
    // items are acked AND the outgoing shift signed — never click a disabled
    // button (it hangs the harness); report it instead.
    const signInEnabled = (await signIn.count()) > 0 && (await signIn.first().isEnabled().catch(() => false));
    if (signInEnabled) {
      await signIn.first().click();
      await cs.page.waitForLoadState("networkidle");
      await waitHas(cs.page, "Signed by both sides");
    } else {
      check("handover incoming sign enabled (acks + outgoing done)", false, "Sign as incoming shift is disabled or absent");
    }
    await reload(cs.page);
    body = await cs.page.textContent("body");
    check("handover signed by both sides — locked", body.includes("Signed by both sides") && body.includes("locked"));
    check("signed handover shows no ack/sign controls", (await cs.page.getByRole("button", { name: "I read this" }).count()) === 0 && (await cs.page.getByRole("button", { name: /Sign as/ }).count()) === 0);
    await cs.ctx.close();
  } else {
    check("handover ack/sign (skipped — no handover)", false, "handover URL not captured");
  }

  // ---------- 11. integrations: sync -> arm failure -> retry ----------
  async function connectionIdFor(labelText) {
    const { ctx, page } = await newPageAs(ADMIN);
    await page.goto(`${BASE}/app/integrations`, { waitUntil: "networkidle" });
    const links = await page.$$eval('a[href*="/app/integrations/"]', (as) => as.map((a) => a.getAttribute("href")));
    let found = "";
    for (const h of [...new Set(links)]) {
      await page.goto(`${BASE}${h}`, { waitUntil: "networkidle" });
      const b = await page.textContent("body");
      if (b.includes(labelText)) { found = `${BASE}${h}`; break; }
    }
    await ctx.close();
    return found;
  }
  {
    const list = await getPage(ADMIN, "/app/integrations");
    check("integrations list shows both connectors (admin sees all facilities)", list.text.includes("Northview EMR") && list.text.includes("Maple Grove Care Records"));
    const nv = await connectionIdFor("Northview EMR");
    check("Northview connector detail opens", !!nv, nv);
    if (nv) {
      const { ctx, page } = await newPageAs(ADMIN);
      await page.goto(nv, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Sync now" }).first().click();
      await page.waitForLoadState("networkidle");
      await waitRe(page, /\d+ applied · \d+ duplicates · 0 failed/);
      let body = await page.textContent("body");
      check("clinic sync runs (applied or duplicates, 0 failed)", /\d+ applied · \d+ duplicates · 0 failed/.test(body), "outcome line present");
      await page.locator("#failureKind").selectOption("timeout");
      await page.getByRole("button", { name: "Arm failure on next sync" }).click();
      await page.waitForLoadState("networkidle");
      await waitRe(page, /armed/i);
      body = await page.textContent("body");
      check("failure armed (timeout)", /armed|Armed|Simulate failure/i.test(body));
      await page.getByRole("button", { name: "Sync now" }).first().click();
      await page.waitForLoadState("networkidle");
      await waitRe(page, /failed/i);
      body = await page.textContent("body");
      check("armed sync fails + connection flips to error", /failed|Failed/.test(body) && /error/i.test(body));
      const inbox = await getPage(ADMIN, "/app/inbox");
      check("failed sync raises inbox sync item", inbox.text.includes("sync") || inbox.text.includes("Sync"));
      // The retry button on the connector detail page is labelled "Retry";
      // "Retry this sync" lives only on the job detail page.
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      if (await retry.count()) {
        await retry.first().click();
        await page.waitForLoadState("networkidle");
        await waitRe(page, /\d+ applied · \d+ duplicates · 0 failed/);
        body = await page.textContent("body");
        check("retry succeeds + reconnects", /\d+ applied · \d+ duplicates · 0 failed/.test(body) || /connected/i.test(body));
      } else {
        check("retry succeeds + reconnects", false, "no Retry button after failed sync");
      }
      await ctx.close();
    }
    const mgc = await connectionIdFor("Maple Grove Care Records");
    if (mgc) {
      const { ctx, page } = await newPageAs(ADMIN);
      await page.goto(mgc, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Sync now" }).first().click();
      await page.waitForLoadState("networkidle");
      await waitRe(page, /\d+ applied · \d+ duplicates · 0 failed/);
      const body = await page.textContent("body");
      check("LTC sync runs (applied or duplicates, 0 failed)", /\d+ applied · \d+ duplicates · 0 failed/.test(body));
      await ctx.close();
    } else {
      check("LTC sync runs", false, "Maple Grove connector not found");
    }
  }

  // ---------- 12. voice: wizard -> review -> confirm exactly one task ----------
  let probeCallUrl = "";
  {
    const { ctx, page } = await newPageAs(CLINICIAN);
    await page.goto(`${BASE}/app/voice/new`, { waitUntil: "networkidle" });
    await page.locator("#wiz-facility").selectOption({ label: "Riverside Clinic" });
    await page.getByLabel("Clinic inbound — new patient enquiry").check();
    await page.getByRole("button", { name: "Continue to run →" }).click();
    await page.getByRole("button", { name: "Play the scripted call" }).click();
    await page.waitForTimeout(1500);
    const showAll = page.getByRole("button", { name: "Show full transcript" });
    if (await showAll.count()) await showAll.click();
    else await page.waitForTimeout(7000);
    await page.getByRole("button", { name: "Review the draft →" }).click();
    await page.getByRole("button", { name: "Send for human review" }).click();
    await page.waitForURL("**/app/voice/calls/*", { timeout: 15000 });
    await page.waitForLoadState("networkidle");
    if (/\/app\/voice\/calls\/[0-9a-f-]+/.test(page.url())) probeCallUrl = page.url();
    const body = await page.textContent("body");
    check("voice wizard files call for human review", !!probeCallUrl && body.includes("Priya Sharma"), probeCallUrl);
    await ctx.close();
  }
  if (probeCallUrl) {
    // The call is at Riverside Clinic — the LTC-scoped manager cannot
    // see it; review is an Organization Admin action here.
    const inbox = await getPage(ADMIN, "/app/inbox");
    check("voice call appears in admin inbox (unreviewed draft)", inbox.text.includes("Priya Sharma"));
    const { ctx, page } = await newPageAs(ADMIN);
    await page.goto(probeCallUrl, { waitUntil: "networkidle" });
    let body = await page.textContent("body");
    check("call detail shows draft + intent", body.includes("new_patient_enquiry") || body.includes("Draft"));
    const confirm = page.getByRole("button", { name: "Confirm — create the follow-up task" });
    if (await confirm.count()) {
      await confirm.first().click();
      await page.waitForLoadState("networkidle");
      await page.waitForFunction(() => document.querySelectorAll('a[href*="/app/tasks/"]').length >= 1, { timeout: 15000 }).catch(() => {});
      await waitButtonCount(page, "Confirm — create the follow-up task", 0);
      body = await page.textContent("body");
      const taskLinks = await page.$$eval('a[href*="/app/tasks/"]', (as) => as.length);
      check("confirm creates the follow-up task (linked on call)", taskLinks >= 1, `${taskLinks} task link(s)`);
      check("second confirm is gone (idempotent review)", (await page.getByRole("button", { name: "Confirm — create the follow-up task" }).count()) === 0);
      console.log(`PROBE-CALL ${probeCallUrl}`);
    } else {
      check("confirm creates the follow-up task", false, "no Confirm button on call detail");
    }
    await ctx.close();
  } else {
    check("voice review/confirm (skipped — no call)", false, "wizard did not reach a call");
  }

  // ---------- 13. reports pages + figures link to lists ----------
  {
    for (const mod of ["clinic", "ltc"]) {
      const r = await getPage(ADMIN, `/app/reports?module=${mod}&period=month`);
      check(`reports ${mod} 200 + Figures as of`, r.status === 200 && r.text.includes("Figures as of"));
      // Capture figure links (label + value) for the runner's DB reconcile.
      const matches = [...r.text.matchAll(/<a[^>]*href="(\/app\/[^"]+)"[^>]*>([\s\S]{0,400}?)<\/a>/g)];
      for (const [, href, inner] of matches) {
        const txt = inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        if (/^\d/.test(txt) || txt.includes("%")) console.log(`REPORT-FIGURE ${mod} ${href} :: ${txt.slice(0, 120)}`);
      }
      const linked = [...new Set(matches.map((m) => m[1]))].filter((h) => h.startsWith("/app/"));
      let bad = 0;
      for (const h of linked.slice(0, 8)) {
        const lr = await getPage(ADMIN, h);
        if (lr.status !== 200) bad++;
      }
      check(`reports ${mod} figure links return 200`, bad === 0, bad ? `${bad} broken` : `${linked.length} links`);
    }
    const r = await getPage(ADMIN, "/app/reports");
    check("reports default shows Integrations & Voice section", r.text.includes("Integrations") && r.text.includes("Voice"));
  }

  // ---------- 14. viewport: no horizontal overflow (1440 + 390) ----------
  {
    const pages = ["/", "/auth/signin", "/app", "/app/tasks", "/app/inbox", "/app/documents", "/app/clinics", "/app/ltc", "/app/ltc/observations/new", "/app/voice", "/app/voice/new", "/app/integrations", "/app/reports"];
    for (const width of [1440, 390]) {
      const { ctx, page } = await newPageAs(ADMIN, width);
      for (const p of pages) {
        await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" });
        const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
        check(`viewport ${width}px ${p}: no horizontal overflow`, m.sw <= m.iw, `scrollWidth=${m.sw} innerWidth=${m.iw}`);
      }
      await ctx.close();
    }
  }
} catch (e) {
  check(`harness error: ${e.message}`, false);
} finally {
  if (browser) await browser.close();
}

console.log(`\n${results.join("\n")}\n\nSMOKE-PHASE6: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
