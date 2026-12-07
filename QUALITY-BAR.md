# HealthOS — QUALITY BAR (Phase 2)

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

## Phase 2 scope (what is built — and what is NOT)

Built (Dec 7, 2026): **Unified inbox** (`/app/inbox` — aggregation over communication events, open tasks, documents awaiting review, AI jobs needing review, unread notifications; clinic first; module filter; facility-scoped; create-follow-up-task from any item); **Documents** (`/app/documents`, `/new`, `/[id]` — private Supabase Storage bucket `documents`, 10 MB limit, sha256 + retention from `Organization.dataRetentionDays`, past-retention flag, never auto-delete; .txt/.md read fully, readable PDFs via pdf-parse, anything else labelled honestly); **AI document processing with human review** (local deterministic engine only — `src/lib/ai/local-engine.ts`, `healthos-local-doc-1`, no external provider, no spend; classification + extraction jobs with confidence; < 0.70 → needs-review, cannot file until a human verifies every field; Extracted = dashed tag, Verified = solid + ✓; every review action audited); **Workflow engine** (`/app/workflows`, `/[id]`, `/new` — server-side transitions; manual advance one step, complete only from the last step, cancel with reason; auto-start "Referral intake" on a classified referral; auto-advance "classified" when the document is classified/extracted and "task-assigned"/"task-created" when a linked task is created; step history from audit events); **Task management on the one model** (create-from-inbox and create-from-document via `relatedEntityType/Id`, detail shows the linked record; **D8 FIXED** — assignee dropdowns list only users with access to the task's facility, enforced server-side on create and reassign, not just in the UI); **Notifications** (`/app/notifications` + unread-count badge in the header nav — in-app only, pointer text never health details; created on task assigned, task escalated, document needs review, AI job needs review, workflow step waiting); **Deeper audit history** (`/app/audit` filters: action search, actor, entity type, date range; per-entity History sections on document, task and workflow detail pages; chain display + MFA-gated export unchanged).

NOT built (later phases): clinic referral workflow (Phase 3); LTC observation + handover workflow (Phase 4); integration simulator (Phase 5). Each is labelled "Not built yet — Phase N" in the app — never presented as working.

## Proven-good list (Phase 2 additions)

- Inbox: aggregates 5 sources with no new table; clinic-before-LTC ordering; a clinic-only manager sees zero LTC items (tested); cross-tenant items never leak (tested).
- Documents: retention = uploadedAt + org `dataRetentionDays` (2555 days, tested); versions carry sha256/byteSize/mimeType/storagePath; storage client initialises only from env — unconfigured, the upload page shows "Document storage is not set up yet" and offers no form (smoke-verified locally, where no keys exist).
- AI: referral letter classifies `referral` at 0.82 and extracts patient/date/reference/physician; a vague note scores 0.35/0.30 and lands in needs-review; filing is refused until every extracted field is verified (tested); a field-less needs-review document is resolved by the human confirm step itself (tested); the engine never invents a field (tested).
- Workflows: manual advance / complete-from-last-step / cancel-with-reason all enforced (tested); a classified referral auto-starts "Referral intake" at step `classified` (tested); creating a task linked to the document auto-advances `task-assigned` (tested); invalid transitions are rejected and leave state unchanged (tested).
- Tasks: out-of-facility assignee refused on create AND on reassign (tested); assigning notifies the assignee with pointer-only text; escalating notifies the facility manager (tested).
- Notifications: mark read / mark all read / unread count (tested); a user cannot mark another user's notification read (tested).
- Audit: action/actor/entity-type/date-range filters (tested); per-entity history on all three detail pages; chain still verifies end to end (smoke).
- Seed: reconciles on consecutive runs (1 org · 2 facilities · 4 locations · 4 departments · 6 users · 6 roles (115 permissions) · 5 tasks (10 history events) · 4 notifications · 2 workflow templates · 4 communication events · 3 documents (6 AI jobs) · 1 workflow instance · audit chain OK).

## Regression gate

Run before any ship:

```sh
npm run build        # Next.js production build, clean
npx tsc --noEmit     # typecheck, clean
npm test             # vitest: permissions + auth + audit chain + tasks + RLS + seed + ai-engine + documents + workflows + inbox + notifications + audit-history (needs TEST_DATABASE_URL)
```

Current status (Phase 2, Dec 7, 2026 — builder verification; independent QA + live-browser UAT still owed):
- `npm test`: **88 passed / 0 failed** (Phase 1 suite 46 + new: ai-engine 7, documents 8, workflows 7, inbox 7, notifications 7, audit-history 5, seed updated — integration vs real local Postgres, incl. cross-tenant and cross-facility negative tests).
- `npx tsc --noEmit`: clean, 0 errors.
- `npm run build`: clean, 28 routes (was 21), zero warnings.
- `npm run regression` (build + full suite): exit 0, 88/88.
- Local production smoke (fresh build, freshly seeded dev DB, harness `scripts/smoke.mjs`): **72/72** — Phase 1 matrix (sign-in → forced MFA enrol → TOTP verify → backup code use + reuse rejected → audit CSV export matrix → facility create via the real service layer + audit chain verifies → all app pages 200 with live seed content → task detail with history → viewport checks 1440 + 390, no horizontal overflow) plus Phase 2: inbox lists seeded communication + task, documents list shows seeded referral + retention, upload page shows the storage-not-set-up state, workflows list shows the Referral intake template + running instance, reception's seeded notification renders, document detail shows extracted fields + the "Processed locally" label, workflow page links a running instance. Dev DB left pristine after verification (reset + re-seeded, 6 users, 0 MFA enrolled).
- Seed re-run reconciles (see Proven-good list).
- Live-browser UAT (user's phone + real Safari) still owed per the standing UAT rule; independent QA required before handover.

## Known limitations (Phase 2)

- **Document upload is NOT verified live: no Supabase project, bucket, or keys exist yet** (see HOSTED-DB-WIRING.md §4 — the dashboard steps to create the private `documents` bucket and set NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY). The upload path is code-complete and unit-tested at the service layer (metadata + local AI processing), but no file has ever been stored in the bucket. Until the bucket exists, the live upload page correctly shows "Document storage is not set up yet" — this is the honest state, not a defect.
- Seeded documents have `storagePath: null` by design (no bytes were ever uploaded for them) — the detail page says so honestly ("File bytes not stored — storage not set up when seeded").
- PDF text extraction depends on pdf-parse (free, pure JS, installed and unit-tested against an unreadable PDF buffer); a real multi-page PDF has not been run through it end to end in this environment.
- The smoke harness corrected one Phase 1 check: the audit-page assertion looked for capital-"V" "Verified", but the pill has always read "Chain verified" (lowercase v) — the check now matches the literal pill text. No product code changed for this.

## Phase 1 scope (what is built — and what is NOT)

Built (Dec 6, 2026): **App scaffold + design-system adoption** (registry vendored via `scripts/sync-design-system.mjs` — the registry remains the source of truth; HealthOS teal theme; `@shared/voice` + `@shared/genie` vendored via `scripts/sync-shared.mjs` for Phase 2/Voice wiring, not copied by hand); **Prisma schema for all 22 shared entities** (§3) with `organizationId` + `facilityId` on every org-owned row, migrations, indexes, retention controls (`Organization.dataRetentionDays`, `Document.retentionUntil`); **Supabase Auth + native TOTP MFA adapter** (`src/lib/supabase-auth.ts` — written + unit-tested against a stub client; live verification pending the hosted project) **and the live local server auth** (bcrypt + server sessions + TOTP MFA + single-use backup codes, OneDocket bar); **roles/permissions** (HCM capability-matrix shape, 6 healthcare roles, server-enforced on every route and mutation, deny-by-default); **shared navigation** (Clinic Operations / LTC Operations module switcher shell — shell only); **organisation/facility/location/department management** (CRUD, synthetic demo tenant only); **audit framework** (server-side append-only hash-chained `audit_events`, audit-of-audit, CSV export gated behind MFA step-up); **demo tenant seeder** (Maple Grove Care Group, synthetic, idempotent, self-checking reconcile line); **tenant RLS** (`supabase/rls.sql`, proven by cross-tenant negative tests against a restricted role).

NOT built (later phases — the Phase 2 items listed here are DONE, see the Phase 2 section above): clinic referral workflow (Phase 3); LTC observation + handover workflow (Phase 4); integration simulator (Phase 5). Each is labelled "Not built yet — Phase N" in the app — never presented as working.

## Proven-good list (Phase 1)

- Auth: bcrypt passwords, server sessions (12 h TTL), TOTP MFA enrolment + verify + single-use backup codes, MFA forced on first sign-in for every org user; sign-in → enrol → verify → backup code → audit CSV export chain re-tested end to end; backup-code reuse rejected; unauthenticated 401; wrong-role 403.
- Permissions: least-privilege defaults (a new user with no role sees nothing); facility scoping (a non-admin sees only their `UserFacilityAccess` facilities); every mutation funnels through `hasPermission`/`requirePermission` + `requireOrgAccess`/`requireFacilityAccess` in the service layer.
- Audit: every mutation writes an event in the same transaction; the database itself rejects UPDATE/DELETE on `audit_events` and `task_events`; the hash chain verifies end to end and breaks when a row is tampered with (tested); audit export is MFA-step-up gated (403 pre-enrolment, 403 while MFA-pending, 403 without `audit.export`, 200 post-MFA for Admin/Auditor). Hashes use recursive sorted-key canonical JSON so Postgres JSONB key reordering on read-back cannot false-break the chain (D1 fix, Dec 7, 2026); the chain also verifies after a facility create with a multi-key payload (tested).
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

Current status (Phase 1 fix round, Dec 7, 2026 — independent QA returned NO SHIP; fixes below, re-QA still owed):
- `npm test`: **46 passed / 0 failed** (permissions 9, auth 8, audit 8, tasks 8, RLS 7, supabase-auth 5, seed 1 — integration vs real local Postgres, incl. cross-tenant negative tests, hash-chain tamper test, MFA enrol/verify/backup-code reuse test). Suite runs in ~55 s on this VM.
- `npx tsc --noEmit`: clean, 0 errors.
- `npm run build`: clean, 21 routes, zero warnings.
- `npm run regression` (build + full suite): exit 0, 46/46.
- Local production smoke (fresh build, freshly seeded dev DB, harness `scripts/smoke.mjs`): **49/49** — sign-in → forced MFA enrol → TOTP verify → backup code use + reuse rejected → audit CSV export matrix (pre-enrolment 403, MFA-pending 403, clinician 403, unauthenticated 401, post-MFA 200) → facility create via the real service layer + audit chain verifies → all 10 app pages 200 with live seed content → task detail with history → viewport checks 1440 + 390, all `scrollWidth == innerWidth` (no horizontal overflow), now including `/app/audit`.
- Seed re-run reconciles (see Proven-good list); dev DB left pristine after verification (re-seeded, 6 users, 0 MFA enrolled).
- Live-browser UAT (user's phone + real Safari) still owed per the standing UAT rule; independent re-QA required before handover.

### Fix round Dec 7, 2026 (QA-REPORT-PHASE1.md — D1 HIGH, D2/D3 MEDIUM, D4/D5/D6 LOW)
- **D1 — audit hash chain false-BROKEN on facility/location/department CRUD:** `canonicalJson()` in `src/lib/audit.ts` used plain `JSON.stringify` (key-order-sensitive), but Postgres JSONB normalises key order on read-back, so verification failed on untampered rows. Fixed with recursive sorted-key canonicalisation; nested strings are JSON-quoted so order-preserving payloads hash exactly as before. Regression tests: facility create via the service layer + chain verifies; canonical-order-insensitivity unit test. **Audit-history invalidation:** stored hashes computed over reordered payloads no longer verify under the new function — audit history was NOT rewritten (append-only by design). All current DBs are synthetic demo/dev data and were re-seeded from scratch after the fix (`prisma migrate reset --force` + seed): `healthos_dev` and `healthos_test`, both reconciling with chain OK. Pre-fix audit history is invalidated by the canonicalisation change; any real (non-demo) database would need a planned hash migration instead of a reset.
- **D2 — `/app/audit` overflow at 390px:** the chain-status pill is `white-space: nowrap` in the synced design-system CSS (left untouched); the audit page now uses a wrapping variant (`.ds-pill-wrap` in the app-owned `globals.css`, row id on its own line). Verified at 390px in headless Chromium in BOTH states: verified chain (smoke, scrollWidth 390) and deliberately broken chain (probe: scrollWidth 390, pill 323px wide).
- **D3 — bcryptjs slowness / suite not green:** measured on this VM — cost-12 hash ~13 s, compare ~8–17 s; the MFA enrolment hashes 10 backup codes, which alone exceeded the 30 s test timeout. Fixed test-side only: vitest `testTimeout` 30 s → 60 s, and bcrypt cost 4 when `NODE_ENV === "test"` (every hash in `src/lib/auth.ts` goes through `bcryptRounds()`). Production stays at cost 12 (OneDocket bar). Suite: 323 s with 3 timeouts → ~55 s, 46/46. **Sign-in latency is still user-visible in production on this VM:** HTTP sign-in measured 2.0–8.2 s (first sign-in after a cold start 11.6 s) at cost 12 — unchanged by design; latency on Vercel may differ and was not measured.
- **D4:** service layer (`src/lib/services/orgs.ts`) now rejects blank/whitespace-only names for facilities, locations and departments (UI already guarded; defence-in-depth), tested.
- **D5:** task-form title placeholder changed from the LTC-flavoured `Review morning observation notes` to the neutral `e.g. Follow up on a referral`.
- **D6:** sign-in route catches DB errors and returns 503 `No database is connected yet` like the other routes (was an empty 500); verified live against a dead database URL.
- **Not built (by design, recorded):** D7 — no show/hide password toggle or forgot-password (admin resets MFA); D8 — task assignee dropdowns list all org users (recorded for the Phase 2 permissions review).
- **Reset side-effect found and fixed in this round:** `prisma migrate reset` drops the `healthos_rls` role's USAGE grant on schema `public` in the test DB, which broke the RLS suite (`permission denied for schema public`). `tests/rls.test.ts` now re-grants USAGE + SELECT in `beforeAll`, so the suite is self-sufficient after any reset.

## Known limitations (Phase 1 — still true in Phase 2)

- No hosted database yet (needs a browser dashboard step — see HOSTED-DB-WIRING.md). The Vercel deployment cannot sign in or show organisation data until one is connected. Wiring note: `HOSTED-DB-WIRING.md`. No production deploy until the hosted DB exists.
- No Vercel project yet (Dec 6, ~7:10 p.m.): `create_git_project` failed — the team's GitHub integration is not installed/scoped to the new `healthos` repo. Dashboard step (install/extend the Vercel GitHub app for `Rtumma756` to include `healthos`), then re-run the command in HOSTED-DB-WIRING.md. No plain project was created as a workaround, so the name stays free.
- Supabase Auth + native TOTP MFA adapter is written but NOT verified against a live Supabase project (no CLI/token in this environment; Docker unavailable so no local `supabase start`). The live auth path is the local server auth; the Supabase path activates only with `AUTH_PROVIDER=supabase` + hosted credentials.
- Supabase MFA has NO native backup codes. In Supabase mode, MFA recovery is an admin action (unenrol so the user can re-enrol); the local path's single-use backup codes do not carry over.
- MFA enrolment requires an authenticator app; there is no self-service MFA reset (Organization Admin resets it).
- Local build quirk (this VM only): `binaries.prisma.sh` is unreachable from the egress proxy (ECONNRESET), so `prisma generate` and the `@prisma/engines` postinstall fail on a fresh `npm install`. Workaround used here: install with `npm install --ignore-scripts`, copy the query-engine binary from OneDocket's `node_modules` (`node_modules/prisma/libquery_engine-debian-openssl-3.0.x.so.node` + `@prisma/engines/`), then `npx prisma generate`. Vercel builds on its own network and is unaffected.
- Tasks are never hard-deleted (their append-only history cannot be cascade-deleted by design); "delete" is a status transition. Facilities with tasks cannot be deleted until the tasks are finished or moved.
