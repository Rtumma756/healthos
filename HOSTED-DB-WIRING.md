# HealthOS — Hosted Database Wiring

The hosted database EXISTS: Supabase project `healthos` (ref
`nprxyqkndjjfpjcthbed`, ca-central-1), created Dec 6, 2026, migrated
and seeded Dec 7 with the Phase 1 seed, live-verified Dec 7 ~08:26
EST. Do NOT create a second Supabase project, do NOT reuse the
accounting-payroll Supabase project, and do NOT touch any OneDocket
Supabase project.

Still open: the Phase 2 seed has never been applied to hosted
(hosted still carries only the Phase 1 seed — 5 tasks, 0 documents,
0 workflow instances). The exact steps, pre/post checks and SQL are
in HOSTED-SEED-RUNBOOK.md. The hosted DB password is NOT on file in
this environment — the holder supplies it via the environment only,
never in chat, logs or a report.

## 0. The project — created Dec 6 (record, not a step)

In the Supabase dashboard (https://supabase.com/dashboard), signed in
as the project owner, the project was created as:

1. **New project**
   - **Name:** `healthos`
   - **Region:** `ca-central-1` (Canada Central — PHIPA discipline: Canadian storage)
   - **Plan:** Free tier
   - A strong database password, stored in the password manager — it is needed once below and never again in chat.
2. Project Settings → API — the Project URL and the `anon` `public` key.
3. Project Settings → Database → Connection string → URI — the direct URI (port 5432) and the **pooler** URI (port 6543, for the Vercel serverless app).

Then run steps 1–5 below, from `~/workspace/healthos-app`. Never print
the password or the full connection string in chat, logs or a report;
pass it only through the environment of the command that needs it.

## 1. Apply migrations to the hosted database

```sh
cd ~/workspace/healthos-app
DATABASE_URL=<direct URI, port 5432, redacted>
  npx prisma migrate deploy
```

This applies every migration in `prisma/migrations/` in order. The
initial migration embeds the append-only triggers
(`supabase/append-only-triggers.sql`) and the RLS policies
(`supabase/rls.sql`), so the hosted database gets both from the same
step. Expect `All migrations have been successfully applied.`

## 2. Seed the hosted database

```sh
cd ~/workspace/healthos-app
DATABASE_URL=<direct URI, port 5432, redacted>
  npm run db:seed
```

The seed is idempotent (it upserts the Maple Grove Care Group demo
tenant) and self-checks: it must print `Seed reconciles.` — 1 org ·
2 facilities · 4 locations · 4 departments · 7 users · 6 roles
(115 permissions) · 5 tasks (10 history events) · 4 notifications ·
2 workflow templates · 4 communication events · 3 documents (6 AI jobs)
· 1 workflow instance · audit chain OK. If it fails, do NOT point the
live app at the database. (The 7th user, `clinician2@maple-grove.demo`,
is new in the Dec 7 fix round — see HOSTED-SEED-RUNBOOK.md.)

## 3. Set environment variables on the Vercel project (production)

Vercel project: `healthos` (Git-linked to `Rtumma756/healthos`) —
**CREATED Dec 6, 2026, ~10:11 p.m. EST:** the user approved extending
the Vercel GitHub app to the `healthos` repo, the project was created
git-linked (project id `prj_gnz5OrzM41prXNtKpfTOWSza0Hcw`), and the
production env vars below were set. Pushing to `main` deploys
automatically. (The earlier `create_git_project` failure — `400
bad_request`, GitHub integration not installed/scoped — is superseded;
do NOT re-run it and do NOT create a plain project named `healthos`.)

Set on the project, production only:

- `DATABASE_URL` — the **pooler** connection string (port 6543)
- `MFA_ENCRYPTION_KEY` — a fresh random passphrase (encrypts TOTP secrets at rest)
- `AUTH_PROVIDER` — `local` (the Phase 1 live path). Do NOT set
  `supabase` until the Supabase Auth path is verified live (step 6).

For the Supabase Auth path (later, after step 6 verification):

- `NEXT_PUBLIC_SUPABASE_URL` — the Project URL from Project Settings → API
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` — the `anon` `public` key

## 4. Create the private `documents` Storage bucket (Phase 2 uploads)

Document upload needs this bucket; without it the upload page shows a
plain "document storage is not set up yet" state and no file is stored
anywhere. In the Supabase dashboard, same project:

1. **Storage → New bucket**
   - **Name:** `documents`
   - **Public bucket:** OFF (private — files are only reachable through
     the app's signed URLs, never a public link)
   - Leave the defaults for everything else; create the bucket.
2. No storage policies need hand-writing for the demo: the app uses the
   service-role key server-side only (never in the browser), so only the
   server can read/write the bucket.
3. Set on the Vercel project (production only), alongside DATABASE_URL:
   - `NEXT_PUBLIC_SUPABASE_URL` — the Project URL from Project Settings → API
   - `SUPABASE_SERVICE_ROLE_KEY` — the `service_role` key from Project Settings → API
     (secret — server only, never print it, never put it in the browser)
4. Redeploy once (Deployments → ⋯ → Redeploy) so the new variables take
   effect, then open the live app → Documents → Upload a document and
   confirm the form appears (it is hidden until the keys are set).
   **DONE Dec 7:** bucket created, keys set, production redeploy
   READY (verified directly against the Storage API, HTTP 200). Sign
   in as the fresh `clinician2@maple-grove.demo` (exists on hosted
   only after the Phase 2 re-seed — HOSTED-SEED-RUNBOOK.md) to verify
   the upload end to end; admin/manager/clinician are all
   MFA-enrolled with secrets not retained.
5. Verify the bucket path: after one upload, Storage → `documents`
   should show `<orgId>/<documentId>/v1`. The document detail page shows
   the same path, the sha256, and the retention date.

## 5. Enable email confirmation in Supabase Auth (for the Supabase path)

Dashboard → Authentication → Providers → Email: **Confirm email ON**.
Supabase Auth is only used when `AUTH_PROVIDER=supabase`; the local
path does not use Supabase Auth at all.

## 6. Deploy

Pushing to `main` deploys automatically (Git-linked project). After
setting the env vars, redeploy once from the Vercel dashboard
(Deployments → ⋯ → Redeploy) or push an empty commit.

## 7. Verify live

- Open the production URL — the homepage loads.
- Sign in as `admin@maple-grove.demo` (demo password in
  QUALITY-BAR.md) → forced to `/auth/mfa/setup` → enrol TOTP →
  backup codes shown once → `/app` loads with live counts.
- Sign out, sign in again → `/auth/mfa` → code verifies → `/app` 200.
- Audit export as Admin → 200 CSV; as Clinician → 403.
- **Supabase Auth path (only if `AUTH_PROVIDER=supabase`):** verify
  sign-up (email confirmation), sign-in, `supabase.auth.mfa` enrol +
  verify, and AAL step-up against the live project, and re-run the
  auth test suite with the hosted credentials, before calling the
  Supabase path live. Until then it stays off.
- **Storage (Phase 2):** create the private `documents` bucket in the
  Supabase dashboard; `DocumentVersion.storagePath` is null until then.
