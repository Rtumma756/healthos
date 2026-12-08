# HealthOS Phase 6 — Summary (quality + deployment)

Branch: `phase6-quality-deployment` (base `77129eb`, unpushed).
Worktree: `~/workspace/healthos-phase6`. Live app:
https://healthos-rtumma756.vercel.app (production
`dpl_7sPNfAxRmcD9VAmYpwcqVxR5p6zu` at `77129eb` — verified via Vercel
CLI, still serving that commit; nothing was pushed or deployed in
Phase 6). Independent QA follows; the user's phone UAT remains the
final proof per phase.

## 1. Full regression — GREEN

| Gate | Result |
|---|---|
| `npm run build` (Turbopack) | clean, exit 0 |
| `npx tsc --noEmit` | clean, 0 errors |
| `npm test` excl. RLS | **194/194, 18 files** |
| `tests/rls.test.ts` (separate, `TEST_DATABASE_URL=healthos_test`) | **7/7** |

Note: running RLS inside `npm test` shows the known cross-DB fixture
flake (3 "fixture not found" failures — fixtures land in the suite DB
while the RLS pool reads `healthos_test`); the separate run is the
gate and it is green. Seed 3×: canonical reconcile line exact every
run; audit chain OK; audit events **192 → 193 → 194 (+1/run, D-4
guard holds)**.

## 2. Live smoke — 107/107, exit 0

Probe `scripts/smoke-phase6.mjs` (new in this branch), headless
Chromium, local production build on a freshly seeded local dev DB,
all 6 roles sign-in + MFA. Final run (run 10): **107 passed, 0
failed**. Coverage: auth + export matrix, all 17 admin pages 200,
dashboard/inbox/documents/workflows/tasks/notifications/audit/clinics/
LTC/reports/integrations/voice/settings/facilities/locations/
departments/organizations, documents upload→process→review→file +
thin-letter gate, referral create + close gate, workflow start/advance,
task create, pointer-only notifications, audit filters + chain,
observation wizard + review/close gates, handover compile → 5 acks →
both signatures → locked, LTC reports figures, integrations sync →
failure simulation → retry, voice wizard → draft → human confirm,
reports pages, 390px + 1440px no horizontal overflow (13 pages).

DB-side reconcile (run-10 DB): audit 192 → 267 (+75, every probe
mutation audited); clinic referrals 2/2 completed within SLA = 100%
(matches the report figure); LTC flagged observations 5/5 reviewed on
time = 100%; voice confirm created exactly 1 action link / 1 task for
the probe call (idempotency verified — second confirm gone).

Runs 3–9 surfaced only probe-side staleness (ActionForm shows its
message inline without refreshing; streamed sections render after
`networkidle`; a bare `count()` returns 0 on a half-streamed page),
all fixed in the probe. One real app issue was found and fixed (below).

## 3. App fix (one, small, safe)

**Task actions now revalidate the linked detail page**
(`src/lib/actions.ts`, `revalidateTaskLinkedPage`). `createTaskAction`
and `transitionTaskAction` revalidated only `/app/tasks`, so a detail
page (referral, observation, document, task, voice call, sync-job,
workflow, inbox) kept serving its cached render without the new or
updated task — e.g. a follow-up task created from a referral never
appeared in that referral's task list. The DB was always correct;
direct replays and fresh-context loads rendered correctly. The fix is
additive (the existing `/app/tasks` revalidation is unchanged) and the
regression gate stayed green (194/194 + 7/7 RLS).

## 4. PHIPA-gates review — `PHASE6-PHIPA-REVIEW.md`

Technical controls VERIFIED (Canadian storage ca-central-1, RBAC +
facility scoping + RLS, hash-chained audit, 12-hour sessions + MFA).
Standing discipline VERIFIED (synthetic-only, never the authoritative
record, nothing auto-filed, AI never diagnoses/prescribes/triages,
no localStorage health data, pointer-only notifications, voice
disclosure). **G1–G4 (PIA, breach-response process, PHIPA agreement,
facility approval) remain OPEN — not done, not claimed.** No real PHI
anywhere.

## 5. Legacy API-key migration — BLOCKED (not done)

The app consumes `SUPABASE_SERVICE_ROLE_KEY` (`src/lib/storage.ts`,
private `documents` bucket) and `NEXT_PUBLIC_SUPABASE_ANON_KEY`
(`src/lib/supabase-auth.ts`, Supabase Auth path only). Installed
`supabase-js` is **2.120.0**, which explicitly understands the new
formats (`isNewApiKey` in the installed dist) — the migration is an
**env-value swap with no code change**. No new key was created or
rotated (no dashboard access in this task). Exact remaining steps:
(1) Supabase dashboard → Settings → API Keys → create a new secret
key (`sb_secret_…`) and publishable key (`sb_publishable_…`);
(2) Vercel → project `healthos` → Environment Variables → set
`SUPABASE_SERVICE_ROLE_KEY` to the new secret key and
`NEXT_PUBLIC_SUPABASE_ANON_KEY` to the new publishable key
(Production); (3) redeploy production; (4) verify sign-in + document
upload live; (5) only then revoke the legacy keys. Legacy keys retire
early 2027.

## 6. Deployment hardening

- Production verified via Vercel CLI: `dpl_7sPNfAxRmcD9VAmYpwcqVxR5p6zu`
  READY at `77129eb` on `main`; `curl` production domain 200,
  `/auth/signin` 200.
- Env-var listing via the connector is not permissioned
  (`list_env_variables` has no reviewed binding); presence is evidenced
  by the live app + the Dec 7 hosted verification. Values never
  reproduced.
- Deployment-protection settings are not exposed by the connector —
  confirm in the Vercel dashboard (Project → Settings → Deployment
  Protection). The app is public with its own sign-in + demo banner,
  the intended posture for a demo.
- Nothing found that would break a fresh deploy.

## Files changed (branch `phase6-quality-deployment`)

- `src/lib/actions.ts` — `revalidateTaskLinkedPage` helper + calls from
  `createTaskAction` / `transitionTaskAction` (the one app fix).
- `scripts/smoke-phase6.mjs` — new live-smoke probe (107 checks).
- `QUALITY-BAR.md` — Phase 6 section added at the top.
- `PHASE6-PHIPA-REVIEW.md` — new, gate-by-gate review with evidence.
- `PHASE6-SUMMARY.md` — this file.

## Still owed

- Independent QA of this branch + the user's phone UAT.
- Live upload test as clinician2, live UAT re-check (owed from Phase 2).
- API-key rotation (steps in §5) + legacy-key revocation after verification.
- G1–G4 process gates (human + facility).
- Vercel dashboard check of deployment-protection settings.
