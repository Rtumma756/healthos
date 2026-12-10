# HealthOS redesign / design-system migration — Stage D fix round

**Branch:** `redesign/design-system-migration` @ `c81bc01` (fix-round commit).
**Date:** Dec 10, 2026. **Main/production untouched. No merge.**
**QA input:** `docs/DESIGN-SYSTEM-MIGRATION/QA-REPORT.md` (CONDITIONAL SHIP, Dec 10).

## Bugs fixed

### BUG-L1 — LOW — Stepper inactive step labels fail contrast (3.06:1)
- **File:** `src/components/ui.tsx:104`
- **Fix:** inactive step label class `text-ink-3` (#8a94a6) → `text-ink-2`
  (#5b6577, 5.88:1 on white per the QA contrast measurement).
- Active labels stay `text-ink`. No other `text-ink-3` use in `ui.tsx`.

### BUG-L2 — LOW — Dialog has no focus trap and no focus return
- **Registry (source of truth):** `~/workspace/design-system/registry/dialog.tsx`,
  branch `healthos-blue-tokens`, commit `113d063` (local only, not pushed).
- **App (vendored copy):** `src/components/design-system/dialog.tsx` — re-synced
  with `npm run sync:design-system`; verified byte-identical to the registry
  copy after sync.
- **App caller:** `src/components/action-form.tsx` — passes its submit button
  as `triggerRef` to `ConfirmDialog`.
- **Behaviour added in `Dialog`:**
  - Tab is trapped inside the panel while open (Shift+Tab wraps first → last;
    focus on the panel itself, or escaped from it, is pulled back in).
  - On close, focus returns to the element that opened the dialog
    (`document.activeElement` saved at open) or to the optional `triggerRef`
    when the caller supplies one — a click does not move focus in every
    browser (Safari leaves focus on `<body>`), so `ActionForm` passes its
    submit button explicitly.
  - `onClose` is held in a ref so the effect runs only on open/close even
    when the caller passes an inline `onClose`.
  - `ConfirmDialog` forwards `triggerRef` to `Dialog`.
- Escape and overlay-click close are unchanged.

### BUG-L3 — LOW — One hardcoded hex colour off-token
- **Files:** `src/components/action-form.tsx:62`, `src/app/globals.css`
- **Fix:** new `--color-bad-dark` token in the `@theme` block
  (`#b91c1c` light; `#ef4444` in the dark `.hos-hero` override, matching the
  dark `--color-bad: #f87171`). The destructive button now uses
  `hover:bg-bad-dark` instead of `hover:bg-[#b91c1c]`.
- Note: `.ds-btn-danger:hover` in the vendored registry `components.css`
  still uses `#b91c1c` — that is registry CSS, outside this finding (QA
  flagged only the app-code hex); left untouched.

## BUG-H1 — HIGH — Preview sign-in never responds (environmental blocker)

### Diagnosis (evidence)
- **Sign-in path (code):** `POST /api/auth/signin`
  (`src/app/api/auth/signin/route.ts`) calls `getDb()` from `src/lib/db.ts`.
  `getDb()` throws immediately when `DATABASE_URL` is unset, and the route
  returns `503 {"error":"No database is connected yet."}`. Otherwise it runs
  `signIn(db, …)` (Prisma user lookup + bcrypt compare). The branch changes
  zero API/auth/DB code, so a Preview-only failure is environmental.
- **Env audit (Vercel project `prj_gnz5OrzM41prXNtKpfTOWSza0Hcw`,
  `filter_project_envs`):** all 5 project env vars were scoped
  **Production-only** — `DATABASE_URL`, `MFA_ENCRYPTION_KEY`,
  `AUTH_PROVIDER`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`.
  No var had a Preview target. (Names and scopes only; no value was printed,
  logged, or reproduced anywhere.)
- **Reproduction (curl, before the fix):** `POST /api/auth/signin` with a
  deliberately wrong password to the branch-tip Preview returned
  `503 {"error":"No database is connected yet."}` in **1.55 s**, while the
  same probe to production returned `401 {"error":"Invalid email or
  password."}` in **2.25 s**. This is exactly the `DATABASE_URL`-unset code
  path — the DB vars were missing on Preview.
  - QA reported a hang (no response in 45/60/150 s) rather than a fast 503.
    The fast 503 reproduced here does not match QA's hang; the hang was
    likely in QA's probe path (browser via a local forward proxy) rather
    than in the app — the route returns 503 without touching the DB when
    the var is absent, so there is nothing in the handler that can hang.
    Either way the missing Preview env vars are the root cause.
- **Root cause:** `DATABASE_URL` (and the other 4 vars) were scoped
  Production-only, so every Preview deployment ran with no database
  connected.

### Fix (environment, no application-code change)
- All 5 vars re-scoped to `["production", "preview"]` via the Vercel API
  (`edit_project_env`, target-only edit — no value was supplied, read, or
  printed). Values verified unchanged by SHA-256 hash comparison of the
  stored (encrypted) values before and after the edit.
- **Important:** re-scoping alone does not fix already-deployed Previews —
  env vars are baked in at deploy time. The pre-existing tip Preview still
  returned `503` after the re-scope (verified: 1.29 s). A fresh deployment
  of the branch is required, which this fix round's push provides.

## New Preview deployment (fix-round commit)

- **Commit:** `c81bc01` — "Fix round: QA BUG-L1/L2/L3 + Preview env scoping (BUG-H1)"
  (5 files, +77/−12), pushed to `origin redesign/design-system-migration`.
- **Deployment:** `dpl_4KQ9xnBcyJSP49jx7jc8GmduiEkQ` — state **READY**
  (matched by project + branch `redesign/design-system-migration` + SHA
  `c81bc01ca9f0b6ab09c3e4ae2386b7184b2f03fe`).
- **URL:** https://healthos-gb3v1j4e7-rtumma756.vercel.app
- **Registry commit (separate repo, local only):**
  `~/workspace/design-system` @ `113d063` on `healthos-blue-tokens`
  (not pushed).

## Sign-in probe — BLOCKED, not yet proven

- New Preview GETs (same probe run): hero `/` **200 in 1.44 s**,
  `/auth/signin` **200 in 1.19 s**.
- `POST /api/auth/signin` (wrong password) to the new Preview: **timed out
  at the 30 s curl limit, twice (code 000, empty body)**. The identical probe
  to **production also timed out at 30 s in the same run**, although
  production had answered `401` in 2.25 s in the earlier probe run and was
  not touched by any change here. The simultaneous failure on the untouched
  production endpoint indicates a probe-path / egress-proxy problem at that
  moment, not an app defect — but it means the BUG-H1 fix is **not yet
  proven live**.
- In addition, the runtime reported that an approval for that probe action
  was not answered in time. The probe must be re-run (same wrong-password
  POST, expecting `401 {"error":"Invalid email or password."}` in ~2–3 s)
  once approval / probe-path access is available. **Do not treat BUG-H1 as
  fixed until that probe answers like production.**
- Expected result when re-run: `401 {"error":"Invalid email or password."}`
  in seconds, proving the Preview DB path works.

## Regression

- `npm run build` — **exit 0, clean** (38 page routes + 7 API routes).
- `npm test` — **7 failed / 21 passed / 180 skipped (208 total)** —
  identical to the QA baseline. All 7 failures are the pre-existing
  `tests/seed.test.ts` DB failures (database unreachable from this VM).
  No new failures.
- `git diff --stat` (branch vs HEAD before fix round): only
  `src/app/globals.css`, `src/components/action-form.tsx`,
  `src/components/design-system/VERSION.json` (sync stamp),
  `src/components/design-system/dialog.tsx`, `src/components/ui.tsx`.
  **No changes under `src/app/api`, `src/lib/auth*`, `src/lib/permissions*`,
  `prisma/`, or seed data.**

## Cosmetic items (not chased, per brief)

- Hero "Voice calls" stat label wrapping at 1440px and the invented numbers
  in a source comment in `src/app/page.tsx:10` — left as-is.

## Outstanding (for the parent / next stage)

1. **Re-run the sign-in probe** on
   https://healthos-gb3v1j4e7-rtumma756.vercel.app (needs the timed-out
   approval). BUG-H1 is fixed at the cause (env scoping) but unproven live
   until the probe answers `401` in seconds.
2. **Do NOT start the QA re-run** until the probe passes — that is the next
   stage, not this one.
3. **Do NOT merge.** Main/production untouched.
