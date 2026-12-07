# HealthOS — QUALITY BAR (Phase 1)

Standing rules, the proven-good list, and the regression gate for the
HealthOS app. Nothing ships unless the gate is green. A regression
suite runs after each fix or update.

## Standing rules (user-stated, all products)

- **ALWAYS FREE** — free tiers only, no paid keys, no spending, no paywall (user, Dec 4, 2026).
- **Always do a UAT as a user** — every build and fix round gets a user-perspective acceptance test (live browser tap-through + phone test) before it is called done. An automated suite alone is never the proof (user, Dec 4, 2026).
- **Regression suite runs after each fix; nothing ships unless green** (user, Dec 3, 2026).
- **Never claim a pass without testing it. Never present simulated functionality as production-ready.**
- **Dedicated independent QA** before any handover (user, Dec 6, 2026) — the builder never certifies its own work.
- **3-step UI rule** where it fits (user, Dec 1, 2026); template library `~/workspace/design-templates/TEMPLATES.md` is the reference for every screen.
- **Design system**: HealthOS theme — deep clinical teal `#0e6b62` (6.37:1 on white), 15px body, H1 24px, 4px base unit / layout in multiples of 8, phone <600dp / tablet 600–840dp / desktop ≥840dp. No gradients, glass effects, neon or decorative shadows. Status is NEVER colour alone. Every screen must pass the 5-second test.
- **Synthetic demo data only.** No real patient or resident data in the repo, the seed, screenshots, or the demo tenant — ever. Every signed-in screen carries the demo banner.
- **PHIPA gates are process gates** (PIA, breach-response process, PHIPA agreement, facility approval) — documented in PHIPA-GATES.md, never claimed done.
- **No browser-localStorage persistence for any health data** — fail closed.

## Phase 1 scope (what is built — and what is NOT)

Built (Dec 6, 2026): **App scaffold + design-system adoption** (registry vendored via `scripts/sync-design-system.mjs` — the registry remains the source of truth; HealthOS teal theme; `@shared/voice` + `@shared/genie` vendored via `scripts/sync-shared.mjs` for Phase 2/Voice wiring, not copied by hand); **Prisma schema for all 22 shared entities** (§3) with `organizationId` + `facilityId` on every org-owned row, migrations, indexes, retention controls (`Organization.dataRetentionDays`, `Document.retentionUntil`); **Supabase Auth + native TOTP MFA adapter** (`src/lib/supabase-auth.ts` — written + unit-tested against a stub client; live verification pending the hosted project) **and the live local server auth** (bcrypt + server sessions + TOTP MFA + single-use backup codes, OneDocket bar); **roles/permissions** (HCM capability-matrix shape, 6 healthcare roles, server-enforced on every route and mutation, deny-by-default); **shared navigation** (Clinic Operations / LTC Operations module switcher shell — shell only); **organisation/facility/location/department management** (CRUD, synthetic demo tenant only); **audit framework** (server-side append-only hash-chained `audit_events`, audit-of-audit, CSV export gated behind MFA step-up); **demo tenant seeder** (Maple Grove Care Group, synthetic, idempotent, self-checking reconcile line); **tenant RLS** (`supabase/rls.sql`, proven by cross-tenant negative tests against a restricted role).

NOT built (later phases): unified inbox, document upload/parse/file/retention, AI document processing, workflow engine execution, task management across shifts (Phase 2); clinic referral workflow (Phase 3); LTC observation + handover workflow (Phase 4); integration simulator (Phase 5). Each is labelled "Not built yet — Phase N" in the app — never presented as working.

## Proven-good list (Phase 1)

- Auth: bcrypt passwords, server sessions (12 h TTL), TOTP MFA enrolment + verify + single-use backup codes, MFA forced on first sign-in for every org user; sign-in → enrol → verify → backup code → audit CSV export chain re-tested end to end; backup-code reuse rejected; unauthenticated 401; wrong-role 403.
- Permissions: least-privilege defaults (a new user with no role sees nothing); facility scoping (a non-admin sees only their `UserFacilityAccess` facilities); every mutation funnels through `hasPermission`/`requirePermission` + `requireOrgAccess`/`requireFacilityAccess` in the service layer.
- Audit: every mutation writes an event in the same transaction; the database itself rejects UPDATE/DELETE on `audit_events` and `task_events`; the hash chain verifies end to end and breaks when a row is tampered with (tested); audit export is MFA-step-up gated (403 pre-enrolment, 403 while MFA-pending, 403 without `audit.export`, 200 post-MFA for Admin/Auditor).
- Tasks: ONE model (Care Handover history + HCM UnifiedTask shape); completing another worker's task without reassignment is refused server-side; history is append-only and renders as the supervisor's source of truth.
- Tenancy: RLS policies on all 22 tenant tables; cross-tenant negative tests pass (restricted role sees zero rows from another tenant; no-tenant session sees nothing); server-layer checks are the primary enforcement (the app role owns the tables, so RLS is defence in depth — see `supabase/rls.sql` header).
- Seed: reconciles on consecutive runs (1 org · 2 facilities · 4 locations · 4 departments · 6 users · 6 roles (115 permissions) · 5 tasks (10 history events) · 3 notifications · 2 workflow templates · audit chain OK).
- Demo credentials (local seed only, DEMO ONLY): password `healthos-demo-2026` for all six demo users — `admin@maple-grove.demo` (Organization Admin), `manager@maple-grove.demo` (Facility Manager), `clinician@maple-grove.demo` (Clinician), `carestaff@maple-grove.demo` (Care Staff), `reception@maple-grove.demo` (Reception), `auditor@maple-grove.demo` (Auditor). No MFA enrolled by design (forced enrolment on first sign-in).

## Regression gate

Run before any ship:

```sh
npm run build        # Next.js production build, clean
npx tsc --noEmit     # typecheck, clean
npm test             # vitest: permissions + auth + audit chain + tasks + RLS + seed (needs TEST_DATABASE_URL)
```

Current status (Phase 1, Dec 6, 2026 — builder self-test; independent QA + live-browser UAT + user phone test still owed):
- `npm test`: **43 passed / 0 failed** (permissions 9, auth 8, audit 5, tasks 8, RLS 7, supabase-auth 5, seed 1 — integration vs real local Postgres, incl. cross-tenant negative tests, hash-chain tamper test, MFA enrol/verify/backup-code reuse test).
- `npx tsc --noEmit`: clean, 0 errors.
- `npm run build`: clean, 21 routes, zero warnings.
- `npm run regression` (build + full suite): exit 0, 43/43.
- Local production smoke (fresh build, freshly seeded dev DB, harness `scripts/smoke.mjs`): **46/46** — sign-in → forced MFA enrol → TOTP verify → backup code use + reuse rejected → audit CSV export matrix (pre-enrolment 403, MFA-pending 403, clinician 403, unauthenticated 401, post-MFA 200) → all 10 app pages 200 with live seed content → task detail with history → viewport checks 1440 + 390, all `scrollWidth == innerWidth` (no horizontal overflow). One real bug found and fixed in the smoke round: the app layout swallowed the MFA redirects (try/catch around `requireSession` sent everyone to `/auth/signin`); the layout now lets `requireSession` redirect directly, re-verified 46/46.
- Seed re-run reconciles (see Proven-good list); dev DB left pristine after verification (re-seeded, 6 users, 0 MFA enrolled).
- Live-browser UAT (user's phone + real Safari) still owed per the standing UAT rule; independent QA required before handover.

## Known limitations (Phase 1)

- No hosted database yet (needs a browser dashboard step — see HOSTED-DB-WIRING.md). The Vercel deployment cannot sign in or show organisation data until one is connected. Wiring note: `HOSTED-DB-WIRING.md`. No production deploy until the hosted DB exists.
- No Vercel project yet (Dec 6, ~7:10 p.m.): `create_git_project` failed — the team's GitHub integration is not installed/scoped to the new `healthos` repo. Dashboard step (install/extend the Vercel GitHub app for `Rtumma756` to include `healthos`), then re-run the command in HOSTED-DB-WIRING.md. No plain project was created as a workaround, so the name stays free.
- Supabase Auth + native TOTP MFA adapter is written but NOT verified against a live Supabase project (no CLI/token in this environment; Docker unavailable so no local `supabase start`). The live auth path is the local server auth; the Supabase path activates only with `AUTH_PROVIDER=supabase` + hosted credentials.
- Supabase MFA has NO native backup codes. In Supabase mode, MFA recovery is an admin action (unenrol so the user can re-enrol); the local path's single-use backup codes do not carry over.
- MFA enrolment requires an authenticator app; there is no self-service MFA reset (Organization Admin resets it).
- Document bytes are NOT stored yet (no Supabase Storage bucket wired; `DocumentVersion.storagePath` is null until Phase 2).
- The start/stop timer, workflow execution, AI processing, and integrations are Phase 2+ — the tables exist, the engines do not.
- Local build quirk (this VM only): `binaries.prisma.sh` is unreachable from the egress proxy (ECONNRESET), so `prisma generate` and the `@prisma/engines` postinstall fail on a fresh `npm install`. Workaround used here: install with `npm install --ignore-scripts`, copy the query-engine binary from OneDocket's `node_modules` (`node_modules/prisma/libquery_engine-debian-openssl-3.0.x.so.node` + `@prisma/engines/`), then `npx prisma generate`. Vercel builds on its own network and is unaffected.
- Tasks are never hard-deleted (their append-only history cannot be cascade-deleted by design); "delete" is a status transition. Facilities with tasks cannot be deleted until the tasks are finished or moved.
