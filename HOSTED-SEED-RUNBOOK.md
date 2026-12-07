# HealthOS — Hosted Phase 2 seed runbook (Dec 7, 2026 fix round)

The code fixes in this round are deployed, but the hosted database
still carries only the **Phase 1 seed** (5 tasks, 0 documents,
0 workflow instances, 3 notifications). The Phase 2 demo data —
3 documents (6 AI jobs), 4 communication events, 1 running workflow
instance, 4 notifications — has never been applied to hosted, and the
live Organizations page shows three names that do not match the seed
file. Both are fixed by ONE re-seed below.

## What is blocked, exactly

The hosted database password is **not on file in this environment**
(no `DATABASE_URL` for hosted in any local `.env`; the Vercel
connector has no env-read operation). The person who holds the
Supabase database password (from Project Settings → Database) must
supply it. Nothing below can run without it — do not guess it.

What is NOT blocked: the tunnel to the pooler is already up in this
environment (listener on `127.0.0.1:5433`, verified Dec 7). If it has
died after a VM/runtime restart, restart it first (step 1).

## 0. What the re-seed does — and does not do

- WIPES and recreates, org-scoped: notifications, communication
  events, facilities (+ locations/departments), roles (+ permissions),
  memberships, facility access, sessions, MFA backup codes.
- Upserts by email: the 7 demo users — **names ARE updated on
  conflict** (`prisma/seed.ts`, user upsert `update: { name, ... }`).
  So the re-seed corrects the three wrong names to the seed file:
  `manager@maple-grove.demo` → Daniel Chen, `carestaff@maple-grove.demo`
  → Sofia Marino, `auditor@maple-grove.demo` → Grace Adeyemi.
  The 7th user is NEW in this round: `clinician2@maple-grove.demo`
  (Dr. Arjun Mehta, second Clinician, Riverside Clinic) — unenrolled
  by design, the account for the live upload verification (step 5).
  It does NOT exist on hosted until this re-seed runs.
- NEVER deletes: the org, audit events, tasks, or users. The live UAT
  task "UAT check Phase 2" (created Dec 7 ~1:25 p.m. EST by
  reception@maple-grove.demo) SURVIVES the re-seed — step 4 verifies it.
- Resets MFA enrolment for all demo users (`mfaEnabled: false`,
  secret cleared, sessions + backup codes wiped). Reception enrolled
  MFA during the Dec 7 UAT — that enrolment WILL be lost. The re-check
  UAT must re-enrol or sign in as an unenrolled user — the fresh
  `clinician2@maple-grove.demo` is unenrolled by design (step 5).
- Writes audit events for the seeded tasks' lifecycle (fix-round
  change), so a seeded task's Audit history agrees with its History.

## 1. Start (or verify) the tunnel

From `~/workspace/healthos-app`, in a terminal that stays open:

```sh
socat -d -d -lf /tmp/socat4.log TCP-LISTEN:5433,fork,reuseaddr \
  PROXY:hatch-egress-proxy:aws-1-ca-central-1.pooler.supabase.com:6543,proxyport=3128
```

Verify the listener before continuing:

```sh
ss -ltn | grep 5433
# expect: LISTEN ... 127.0.0.1:5433 (or *:5433)
```

This forwards local `127.0.0.1:5433` to the Supabase pooler
(`aws-1-ca-central-1.pooler.supabase.com:6543`, project
`nprxyqkndjjfpjcthbed`, ca-central-1) through the egress proxy.
No password is involved at this step.

## 2. Pre-seed snapshot (record the before-state)

```sh
cd ~/workspace/healthos-app
# HOSTED_DATABASE_URL comes from the password holder, passed ONLY
# through the environment — never typed into chat, never printed.
# Take the pooler URI from Supabase → Project Settings → Database →
# Connection string → URI (port 6543) and replace ONLY the host with
# 127.0.0.1:5433, keeping user, password, database and options:
#   postgresql://postgres.nprxyqkndjjfpjcthbed:<password>@127.0.0.1:5433/postgres?pgbouncer=true&sslmode=require
# Single line, run exactly as written: PGPASSWORD prefixes the psql
# invocation, so the password reaches psql and nothing else.
PGPASSWORD='<password>' psql 'postgresql://postgres.nprxyqkndjjfpjcthbed@127.0.0.1:5433/postgres?sslmode=require' -v ON_ERROR_STOP=1 -f scripts/hosted-check.sql > /tmp/healthos-hosted-before.txt 2>&1
```

Check `/tmp/healthos-hosted-before.txt` shows:

- Users: Amara Osei, **Daniel Okafor**, Dr. Priya Nair, **Grace Liu**,
  Liam Tremblay, **Sofia Rossi** (the three wrong names — expected
  before the re-seed), 6 users total.
- Tasks: 6 rows, including "UAT check Phase 2".
- Documents: 0. Workflow instances: 0. Notifications: 3.
  Communication events: 0.

If the user rows already show Daniel Chen / Sofia Marino /
Grace Adeyemi, the names were fixed by another run — say so and
still run the seed (documents/workflows are still missing).

## 3. Run the Phase 2 seed against hosted

```sh
cd ~/workspace/healthos-app
# EXPORT the URL — a bare `DATABASE_URL='...'` line on its own does NOT
# reach the seed (a non-exported assignment is invisible to child
# processes, and the seed then silently falls back to the local .env
# database instead of hosted). `export` makes it visible to
# `npm run db:seed` below. Run the export line, then the seed, in the
# same shell. Never run the assignment without `export`, and never
# print the URL.
export DATABASE_URL='postgresql://postgres.nprxyqkndjjfpjcthbed:<password>@127.0.0.1:5433/postgres?pgbouncer=true&sslmode=require'
npm run db:seed
```

Expected output (the reconcile line — counts must match exactly, except
tasks/history, workflow instances, documents, AI jobs and templates,
which may read higher because the UAT task survives and because a
manager-started instance or a user-uploaded document is tolerated by
the seed self-check):

```
Seed reconciles: 1 org · 2 facilities · 4 locations · 4 departments · 7 users · 6 roles (115 permissions) · 6 tasks (11 history events) · 4 notifications · 2 workflow templates · 4 communication events · 3 documents (6 AI jobs) · 1 workflow instance · audit chain OK.
```

Notes on the numbers: **6 tasks (11 history events)**, not 5 (10) —
the UAT task adds one task and its own `created` history event (11 =
10 seeded + 1; more if the UAT task was transitioned afterwards — the
seed self-check tolerates extra user-created tasks by design, and
prints the real counts). If it reads 5 tasks, the UAT task is gone —
STOP and report it. The audit chain must read OK; if it reads BROKEN,
stop and report it.

If `npm run db:seed` fails on the pooler with a Prisma prepared-
statement error (`prepared statement "s1" already exists` — a
transaction-mode pooler artefact seen Dec 7), retry once with
`?pgbouncer=true` in the URL (already in the URL above); if it still
fails, report the exact error — do not hand-edit rows to compensate.

## 4. Post-seed verification (same queries, after-state)

```sh
# Single line, run exactly as written (same shape as step 2).
PGPASSWORD='<password>' psql 'postgresql://postgres.nprxyqkndjjfpjcthbed@127.0.0.1:5433/postgres?sslmode=require' -v ON_ERROR_STOP=1 -f scripts/hosted-check.sql > /tmp/healthos-hosted-after.txt 2>&1
```

Check `/tmp/healthos-hosted-after.txt` shows:

- Users: **Daniel Chen** (manager@), **Sofia Marino** (carestaff@),
  **Grace Adeyemi** (auditor@) — the three names now match
  `prisma/seed.ts`. Amara Osei, Dr. Priya Nair, Liam Tremblay unchanged.
  **7 users total**, including the new **Dr. Arjun Mehta**
  (`clinician2@maple-grove.demo`, Clinician, Riverside Clinic,
  MFA off). The hosted-check query now also shows each user's role
  and MFA status — the exact columns the Organizations page renders.
- Tasks: 6 rows, **including "UAT check Phase 2"** (proves the seed
  did not delete it).
- Documents: 3 (Referral letter — cardiology; Lab summary — CBC;
  Note — follow-up call). AI jobs: 6. Workflow instances: 1
  (Referral intake, running at `classified`). Communication events: 4.
  Notifications: 4.
- The vaccine-fridge task (`10000000-0000-0000-0000-000000000005`)
  has audit events `task.created` + `task.escalated` (fix 5).

## 5. Live re-check (parent's UAT, after the deploy)

- Documents list shows 3 documents; the referral shows the full
  review flow (classification 0.98, extracted fields, verify → confirm
  → file as Facility Manager / Organization Admin).
- Workflows list shows 1 running instance; a manager can advance it.
  As Reception the page now says starting needs a Facility Manager or
  Organization Admin.
- Inbox rows all carry "Create follow-up task"; the document detail
  page has the same action.
- Timestamps show Toronto time (a task created 1:25 p.m. EST reads
  1:25 p.m., not 6:25 p.m.).
- Reception's MFA enrolment from the Dec 7 UAT is gone — re-enrol, or
  use the fresh `clinician2@maple-grove.demo` (unenrolled by design).
- **Live upload verification (Addition 1 — needs the bucket + keys,
  now set, and this re-seed):** sign in as
  `clinician2@maple-grove.demo` with the demo password → forced MFA
  enrolment (TOTP) → `/app/documents/new` shows the upload FORM
  (not the "Your role does not allow creating documents" denial) →
  upload a small `.txt` file at Riverside Clinic → confirm Storage →
  `documents` bucket shows `<orgId>/<documentId>/v1` → open the
  document detail page and confirm it shows the sha256, the retention
  date, and the storage path. The detail page's review loop is still
  admin/manager-only (clinician2 can upload, not verify/file).

## 6. How the wrong names got there (fix 6 finding)

- The names Daniel Okafor / Grace Liu / Sofia Rossi appear in NO
  committed version of `prisma/seed.ts` (checked: `git log -S`
  finds nothing; the Phase 1 seed at `999b683` already says Daniel
  Chen / Grace Adeyemi / Sofia Marino).
- The app has NO user-name edit surface (the Organizations page is
  read-only for people), so they were not changed in the UI.
- **Addition 2 (Dec 7 fix round) — the code is NOT the culprit.**
  `src/app/app/organizations/page.tsx` reads `db.user.findMany`
  (org-scoped, ordered by name) and renders `PersonCell name={u.name}`
  — the name string verbatim plus an avatar derived from it. The only
  other columns shown are `user.email`, the role name via
  `userRoles → role`, and `mfaEnabled`. `Membership` carries no name
  field, and there is no join, mapping, or display-name override
  anywhere on the path. The page (force-dynamic, no cache) can only
  show a name that is literally in `users.name` at render time — so
  "Sofia Rossi" was a DATA issue: the hosted row held that name when
  the UAT looked. The sign-in display reads the same row, so the two
  observations at different times imply the row changed between them.
  No code fix was needed or made; the re-seed's upsert corrects the
  row. `scripts/hosted-check.sql` now selects name + email + role +
  MFA status (the page's exact sources) so the post-seed check proves
  the correction; the DB half is still owed (same password blocker).
- The only remaining route is a seed run from an uncommitted seed
  variant (or a direct DB edit) during the Dec 7 morning hosted
  setup. No code change can prevent a recurrence from that route;
  the protection is the re-seed itself (the upsert overwrites names
  on conflict) plus this runbook. No seed-file name change is needed:
  the seed file already holds the correct names.
