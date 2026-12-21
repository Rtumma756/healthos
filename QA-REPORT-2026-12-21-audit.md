# HealthOS — Audit/Fix QA Report, Dec 21, 2026

Builder round approved by Rakesh. Base: `74aa03a` (production commit,
deployment `dpl_8dKEmqSJ4st7fPqK4e6qTiPzYJEA`). Branch:
`healthos-audit-fix-20261221`. **Preview only — no promotion, no
migration/DDL, no hosted-DB writes, no env edits. The Dec 21 soak was
not restarted; the P1 transaction issue is not claimed cured and its
retry logic was not touched.**

Preview: https://healthos-bdmhf2vtc-rtumma756.vercel.app
(deployment `dpl_zWP8kz5WcAyt3mzh3dDiTdv7rCm4`, target null, alias [] —
verified 200 with full security headers + Beta/PHIPA labels on `/` and
`/auth/signin`). Production re-checked after deploy: same ETag
`d4ac5028b404950211c8782b2267e12b`, still HSTS-only, no Beta label —
alias untouched.

## Findings and fixes

### 1. Security headers / CSP — FIXED
Production served only Vercel's HSTS (verified `curl -sI`). Added via
`next.config.ts` `headers()` on `/:path*`: CSP (`default-src 'self'`,
`frame-ancestors 'none'`, `base-uri 'self'`, `object-src 'none'`,
`form-action 'self'`, `connect-src 'self'`, img/media `data:`/`blob:`
for MFA QR + avatar + voice playback), `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff`, `Referrer-Policy:
strict-origin-when-cross-origin`, `Permissions-Policy`
(camera/geolocation/payment/usb off, microphone self-only for voice
notes), `Cross-Origin-Opener-Policy: same-origin`,
`X-DNS-Prefetch-Control: off`, and `poweredByHeader: false`.
Honest limit: `script-src`/`style-src` keep `'unsafe-inline'` — Next.js
inline bootstrap/RSC payloads need it without a nonce pipeline
(residual below). `'unsafe-eval'` is development-only.

### 2. Honest labels — GAPS FIXED
Already good: landing synthetic-data + PHIPA-gate wording, demo-tenant
disclosure, voice page "Simulated rows are demo data only — no real
call was placed" (Twilio not claimed live; adapter inert without env).
Gaps fixed: "Beta" appeared nowhere — now in metadata title
(`HealthOS (Beta demo) — …`), landing pill + footer, every auth page
(shared shell: "Beta demo — synthetic data only. Not for real patient
or resident data; PHIPA process gates are documented, not done"), and
the signed-in `DemoBanner`. Metadata description now carries the same
warning. No "PHIPA compliant" claim anywhere (test-asserted).

### 3. Phone / tablet / desktop — VERIFIED + HARDENED
Headless Chromium against the local production build + seeded local DB:
`/`, `/auth/signin`, `/auth/register`, and post-sign-in MFA setup at
390 / 768 / 834 / 1280 px — **no horizontal overflow at any width**
(scrollWidth == clientWidth everywhere), no CSP console errors, local
demo sign-in reached MFA setup. Touch targets: landing nav links,
logo, breadcrumb links, toolbar Clear, TextLink, auth logo/back link
raised to ≥44px (`min-h-11`); main CTAs were already 48px. Remaining
sub-40px: inline sentence links ("Create one", "Sign in") — WCAG
inline-link exception, left as-is. Hardening: `overflow-x: clip` on
body (sticky-safe), `img/video max-width: 100%`, table cells
`overflow-wrap: anywhere` (settings table already scrolls in its
wrapper; list tables stack to cards <600px).

### 4. Security quick audit — LOW-RISK FIXES
Already good: session cookie HttpOnly + SameSite=Lax + Secure in
production, 12h server sessions, MFA gates, server actions (Next
origin check), generic auth errors, Twilio webhook signature-first,
transcribe 25MB file cap, document upload 10MB cap, audit-export MFA
step-up.
Fixed (new `src/lib/http-guard.ts`, wired into routes):
- Same-origin (CSRF defence-in-depth) check on all mutating API routes:
  signin, register, MFA verify, MFA setup-complete, signout, transcribe.
  Verified live locally: foreign Origin → 403.
- JSON body size caps enforced on bytes read (8KB auth, 4KB MFA);
  oversized → 413 (verified live). Transcribe rejects >26MB by
  Content-Length before multipart parsing.
- Best-effort rate limits: sign-in 15/10min per IP+email, register
  10/hr per IP, MFA verify 15/10min per IP → 429. **Honest limit:
  per-instance memory on serverless — slows single-source brute force,
  not a distributed limiter.**
- MFA secret / backup-code responses now `Cache-Control: no-store`.
- Transcribe provider error detail no longer returned to the client
  (server log only); app error page no longer renders raw
  `error.message` (digest ref only).
- Clear-session cookie now carries `Secure` in production, matching
  the session cookie.
- `npm run lint` was broken (no ESLint config in repo): added
  `eslint.config.mjs` (Next core-web-vitals) and fixed the one error
  in a touched file. 15 pre-existing problems remain in untouched
  files (vendored `@shared` genie/voice, design-system, `actions.ts`
  `module` variable, inbox/reports/voice-wizard) — residual, not
  silently fixed in an audit round.

### 5. Tests
New `tests/audit-2026-12-21.test.ts` (25 tests): headers config, labels
on landing/auth/shell/metadata, http-guard units, cookie flags, route
guard presence. Full suite against an ephemeral local Postgres 16
(migrations applied locally only): **328 passed, 18 failed, 7 skipped
(353 total, 27 files)**. All 18 failures are pre-existing date-rot:
`tests/appointments.test.ts` (16) fixtures pinned to Dec 16–20, 2026
slots that are now in the past ("That time is already past"), and
`tests/referrals.test.ts` (2) SLA/inbox expectations on the same
pinned dates. Unrelated to this round; not fixed here (fixture
refactor is its own round). `db-transaction-retry.test.ts` 7/7 pass —
P1 logic untouched. RLS tests skipped (7, need Supabase env).
Build: `npm run build` green (no DB env). Typecheck clean. Lint:
touched files clean; 15 pre-existing problems elsewhere (above).

## Residuals (honest list)
- CSP `'unsafe-inline'` for script/style until a nonce pipeline exists.
- Rate limiter is per-instance; shared-store limiter (e.g. Upstash)
  needed before real-firm use.
- 18 date-rotted tests (appointments/referrals fixtures) need a
  relative-date refactor; suite is not green until then.
- 15 pre-existing lint problems in untouched/vendored files.
- Inline sentence links <44px (WCAG inline exception).
- PHIPA process gates G1–G4 still not done; Twilio/Groq not configured
  live; P1 transaction issue not cured; soak stopped. Beta demo,
  synthetic data only.
- Signed-in app-shell overflow was not measured past MFA setup locally
  (MFA enrolment not completed in the headless run); unauth + MFA
  surfaces measured at all four widths. Independent tester should
  cover signed-in screens on the Preview.

## Production untouched proof
Production deployment before/after: `dpl_8dKEmqSJ4st7fPqK4e6qTiPzYJEA`
@ `74aa03a`; production headers re-checked after Preview deploy
(still HSTS-only, no CSP) — see final verification below.
