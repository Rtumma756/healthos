# HealthOS — Phase 2: Shared Operational Engine

One operations system for family medical clinics and long-term care
facilities. Phase 1 built the shared foundation (real sign-in + MFA,
roles enforced on the server, organisations / facilities / locations /
departments, one task model, tenant isolation, hash-chained audit log).
Phase 2 adds the shared operational engine: unified inbox, document
upload → parse → file → retention (private Supabase Storage bucket),
local AI document processing with human review (no external provider),
the workflow engine, task management on the one model (facility-scoped
assignees), in-app notifications, and a deeper audit-history UI.
Clinic workflows (Phase 3) and LTC workflows (Phase 4) build on this;
nothing in those phases is built yet.

- **Stack:** Next.js 16.4 + React 19 + TypeScript 5 + Tailwind v4 + Prisma 6, Vercel Hobby, Postgres on Supabase free tier (ca-central-1). Always free.
- **Design:** shared design-system registry (vendored via `npm run sync:design-system`), HealthOS teal theme `#0e6b62`.
- **Docs:** `QUALITY-BAR.md` (standing rules + regression gate + demo credentials), `HOSTED-DB-WIRING.md` (the one blocked step: create the Supabase project), `PHIPA-GATES.md` (process gates — not done), `~/workspace/healthos/ARCHITECTURE-AND-REUSE-REPORT.md` (Phase 0 architecture).

## Run locally

```sh
npm install --ignore-scripts   # see QUALITY-BAR.md for the Prisma engine quirk on this VM
npx prisma generate
npm run db:migrate             # applies migrations to healthos_dev
npm run db:seed                # Maple Grove demo tenant; must print "Seed reconciles."
npm run dev
```

Demo sign-in: `admin@maple-grove.demo` / `healthos-demo-2026` (all six
demo users share the demo password; see QUALITY-BAR.md). MFA enrolment
is forced on first sign-in.

## Tests

```sh
npm test            # vitest (needs TEST_DATABASE_URL — local healthos_test)
npm run regression  # build + full suite
```

## Structure

```
src/app/            pages + API routes (auth, app shell, audit export)
src/lib/            db, auth, session, audit (hash chain), permissions
                    (capability matrix), access (tenant scoping),
                    supabase-auth (Supabase Auth + MFA adapter),
                    ai/ (local document engine — no external provider),
                    storage.ts (Supabase Storage client),
                    services/ (org, task, document, workflow, inbox,
                    notification, assignee, audit-history services),
                    actions.ts
src/components/     design-system (vendored registry), ui primitives
prisma/             schema (22 shared entities) + migrations + seed
supabase/           rls.sql (tenant RLS), append-only-triggers.sql
scripts/            sync-design-system.mjs, sync-shared.mjs
```

## What is NOT built yet

Phase 3 (clinic referral workflow), Phase 4 (LTC observation +
handover), Phase 5 (integration simulator). Those pages say so in the
app. Document upload needs the private `documents` Storage bucket
(see HOSTED-DB-WIRING.md) — until it exists the upload page says so
plainly and seeded documents demonstrate the review flow.
