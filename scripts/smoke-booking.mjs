// Focused headless smoke probe for the booking diary (Dec 10, 2026).
// Run: npm run build && DATABASE_URL=<test-db> npx next start -p 3101
//      DEMO_PASSWORD=<demo password> node scripts/smoke-booking.mjs
// Signs in as the demo admin (MFA enrol via the API when needed, same
// pattern as scripts/smoke-phase6.mjs), then drives the diary pages in
// headless Chromium at 390px and 1440px: day / week / month views, the
// new-booking form, one appointment detail page, and the referral
// detail page's diary link. Checks no horizontal overflow and that the
// diary copy renders. Then books one probe slot through the real UI,
// proves the same slot is refused a second time (conflict block), marks
// the probe booking completed, and deletes ONLY the probe appointment
// row afterwards so the seeded demo tenant is left exactly as found
// (2 appointments); its audit events stay — the chain verifies over
// hashes, and the seed tolerates extra history events.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));
const requireHere = createRequire(join(here, "..", "package.json"));
const { authenticator } = requireHere("otplib");
const { chromium } = requireHere("playwright-core");
const { Client } = requireHere("pg");

const BASE = process.env.SMOKE_BASE || "http://localhost:3101";
const PASSWORD = process.env.DEMO_PASSWORD;
if (!PASSWORD) {
  console.error("DEMO_PASSWORD is required.");
  process.exit(2);
}
const ADMIN = "admin@maple-grove.demo";

let pass = 0;
let fail = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  if (ok) pass++;
  else fail++;
}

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

const jar = makeJar();
let totpSecret = null;
async function signIn() {
  const res = await jar.fetchWithCookies(`${BASE}/api/auth/signin`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: ADMIN, password: PASSWORD }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status !== 200) return { ok: false, status: res.status, data };
  if (data.needsMfa === false) {
    const begin = await jar.fetchWithCookies(`${BASE}/api/auth/mfa/setup-begin`);
    const bdata = await begin.json().catch(() => ({}));
    if (begin.status !== 200 || !bdata.secret) return { ok: false, status: begin.status, data: bdata };
    totpSecret = bdata.secret;
    const good = await jar.fetchWithCookies(`${BASE}/api/auth/mfa/setup-complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: bdata.secret, code: authenticator.generate(bdata.secret) }),
    });
    if (good.status !== 200) return { ok: false, status: good.status, data: await good.json().catch(() => ({})) };
    return { ok: true, enrolled: true };
  }
  if (!totpSecret) return { ok: false, status: 0, data: { error: "already enrolled, no secret on file — run against a freshly seeded DB" } };
  const v = await jar.fetchWithCookies(`${BASE}/api/auth/mfa/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: authenticator.generate(totpSecret) }),
  });
  return { ok: v.status === 200, status: v.status };
}

function cookies() {
  return [...jar.jar.entries()].map(([name, value]) => ({ name, value, domain: "localhost", path: "/" }));
}

const browser = await chromium.launch({
  // The repo's smoke probes use the Playwright Chromium already in the
  // cache (1255); the freshly installed playwright-core expects a newer
  // shell, so point at the cached binary instead of downloading.
  executablePath:
    process.env.PLAYWRIGHT_CHROMIUM ||
    `${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`,
});
async function probePage(width, path, mustContain) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  await ctx.addCookies(cookies());
  const page = await ctx.newPage();
  const res = await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded" });
  // networkidle never settles on these streamed pages; wait for the
  // page's own heading text instead.
  await page.waitForFunction(
    (needle) => document.body.innerText.includes(needle),
    mustContain[0],
    { timeout: 30000 },
  ).catch(() => {});
  await page.waitForTimeout(800);
  const body = (await page.content()) || "";
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const text = await page.evaluate(() => document.body.innerText);
  check(`${width}px ${path} → HTTP ${res?.status()}`, res?.status() === 200);
  check(`${width}px ${path} no horizontal overflow`, overflow <= 0, overflow > 0 ? `overflow ${overflow}px` : "");
  for (const needle of mustContain) {
    const found = text.includes(needle);
    check(`${width}px ${path} shows "${needle}"`, found);
    if (!found) {
      console.log(`  --- innerText excerpt (${path}) ---`);
      console.log(text.slice(0, 1200).replace(/\n+/g, " | "));
    }
  }
  await ctx.close();
  return { pageText: text, body };
}

const s = await signIn();
check("sign-in + MFA as admin", s.ok, s.ok ? (s.enrolled ? "enrolled just now" : "TOTP verified") : `HTTP ${s.status} ${JSON.stringify(s.data ?? {})}`);
if (!s.ok) {
  await browser.close();
  process.exit(1);
}

// Seeded diary content lives on Dec 16 / Dec 18 (REF-1042 10:30 Dec 16,
// REF-1044 14:00 Dec 18).
const DAY = "/app/appointments?view=day&date=2026-12-16";
const WEEK = "/app/appointments?view=week&date=2026-12-16";
const MONTH = "/app/appointments?view=month&date=2026-12-16";

for (const width of [390, 1440]) {
  await probePage(width, DAY, ["Booking diary", "Dr. R. Patel", "Room availability", "not the clinical record"]);
  await probePage(width, WEEK, ["Booking diary", "Dr. R. Patel"]);
  await probePage(width, MONTH, ["Booking diary", "December 2026"]);
}

// Find one seeded appointment id + one referral id from the day page.
const dayHtml = (await (await jar.fetchWithCookies(`${BASE}${DAY}`)).text()) || "";
const apptMatch = dayHtml.match(/\/app\/appointments\/([0-9a-f-]{36})/);
const apptId = apptMatch?.[1];
check("day page links a seeded appointment", !!apptId, apptId ?? "no link found");
const refMatch = dayHtml.match(/\/app\/clinics\/referrals\/([0-9a-f-]{36})/);
const refId = refMatch?.[1];
check("day page links a referral", !!refId, refId ?? "no link found");

if (apptId) {
  for (const width of [390, 1440]) {
    await probePage(width, `/app/appointments/${apptId}`, ["Dr. R. Patel", "Referral target date", "Change this appointment"]);
  }
}
if (refId) {
  for (const width of [390, 1440]) {
    await probePage(width, `/app/clinics/referrals/${refId}`, ["Book appointment in the diary"]);
  }
  await probePage(1440, `/app/appointments/new?referralId=${refId}&date=2026-12-16`, [
    "Book appointment",
    "Already booked that day",
    "Dr. R. Patel",
  ]);
}

// --- Live booking through the UI: book a free slot, prove the same
// slot is refused, mark it completed, then remove the probe row. ---
let probeApptId = null;
if (refId) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addCookies(cookies());
  const page = await ctx.newPage();
  await page.goto(`${BASE}/app/appointments/new?referralId=${refId}&date=2026-12-16`, { waitUntil: "domcontentloaded" });
  // Free slot: Dec 16, 13:00, 30 min, Exam Room 3 (seeded bookings are
  // 10:30 Patel and 14:00 Nguyen on other days — 13:00 is clear).
  await page.fill("#new-when", "2026-12-16T13:00");
  const roomOption = await page.$eval("#new-room", (sel) => {
    const opt = [...sel.options].find((o) => o.text.includes("Exam Room 3"));
    return opt ? opt.value : "";
  });
  if (roomOption) await page.selectOption("#new-room", roomOption);
  await page.getByRole("button", { name: "Book appointment", exact: true }).click();
  await page.waitForTimeout(1500);
  const bookedText = await page.evaluate(() => document.body.innerText);
  check("UI booking succeeds", bookedText.includes("Appointment booked"), bookedText.slice(0, 200));
  // The same slot again must be refused with the plain-words message.
  await page.goto(`${BASE}/app/appointments/new?referralId=${refId}&date=2026-12-16`, { waitUntil: "domcontentloaded" });
  await page.fill("#new-when", "2026-12-16T13:00");
  if (roomOption) await page.selectOption("#new-room", roomOption);
  await page.getByRole("button", { name: "Book appointment", exact: true }).click();
  await page.waitForTimeout(1500);
  const refusedText = await page.evaluate(() => document.body.innerText);
  check("UI booking refuses the double booking", /already has an appointment|already booked|already taken/i.test(refusedText));
  await ctx.close();

  // Find the probe row (13:00 Dec 16) and mark it completed in the UI,
  // then delete the row so the demo tenant is left as found.
  // The probe DB is the isolated schema when SMOKE_DATABASE_URL is set
  // (see the smoke run notes); otherwise the shared TEST_DATABASE_URL.
  const dbUrl =
    process.env.SMOKE_DATABASE_URL ||
    readFileSync(join(here, "..", ".env"), "utf8")
      .split("\n")
      .find((l) => l.startsWith("TEST_DATABASE_URL="))
      ?.split("=")[1]
      ?.replace(/"/g, "");
  const client = new Client({ connectionString: dbUrl });
  await client.connect();
  // pg ignores the ?schema= query param that Prisma honours — set the
  // search path explicitly so the cleanup queries hit the same schema
  // the server used (booking_smoke), not the shared public schema.
  const schemaMatch = dbUrl.match(/[?&]schema=([^&]+)/);
  if (schemaMatch) await client.query(`SET search_path TO "${schemaMatch[1]}", public`);
  const found = await client.query(
    // The form's datetime-local value is read by the server in the
    // server's own timezone (UTC here — the same convention as the
    // referral follow-up form), so 13:00 lands at 13:00 UTC.
    "select id from clinic_appointment_references where \"referralId\" = $1 and \"scheduledAt\" = '2026-12-16T13:00:00Z' and status = 'booked'",
    [refId],
  );
  probeApptId = found.rows[0]?.id ?? null;
  check("probe booking row exists in the DB", !!probeApptId, probeApptId ?? "");
  if (probeApptId) {
    const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx2.addCookies(cookies());
    const page2 = await ctx2.newPage();
    await page2.goto(`${BASE}/app/appointments/${probeApptId}`, { waitUntil: "domcontentloaded" });
    await page2.getByRole("button", { name: "Mark completed", exact: true }).click();
    await page2.waitForTimeout(1500);
    const doneText = await page2.evaluate(() => document.body.innerText);
    check("UI status change to completed", /marked completed|Completed/.test(doneText));
    await ctx2.close();
    await client.query("delete from clinic_appointment_references where id = $1", [probeApptId]);
    const remaining = await client.query("select count(*) from clinic_appointment_references where \"organizationId\" = (select id from organizations where name = 'Maple Grove Care Group')");
    check("demo tenant left with its 2 seeded appointments", remaining.rows[0].count === "2", `${remaining.rows[0].count} rows`);
  }
  await client.end();
}

await browser.close();
console.log(`\nSmoke: ${pass} passed, ${fail} failed.`);
process.exit(fail === 0 ? 0 : 1);
