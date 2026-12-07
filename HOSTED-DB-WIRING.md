# HealthOS — Hosted Database Wiring

The hosted database does NOT exist yet: creating the Supabase project
needs a browser dashboard step, and there is no Supabase CLI or token
in this environment. Do NOT try to create it from the CLI — there is
no supported path. Do NOT reuse the accounting-payroll Supabase project
and do NOT touch any OneDocket Supabase project.

## 0. The one blocked step — create the Supabase project

In the Supabase dashboard (https://supabase.com/dashboard), signed in
as the project owner:

1. **New project**
   - **Name:** `healthos`
   - **Region:** `ca-central-1` (Canada Central — PHIPA discipline: Canadian storage)
   - **Plan:** Free tier
   - Set a strong database password and store it in the password manager — it is needed once below and never again in chat.
2. Wait for the project to finish provisioning (a few minutes).
3. In the dashboard: **Project Settings → API** — note the Project URL and the `anon` `public` key.
4. In the dashboard: **Project Settings → Database → Connection string → URI** — note the direct URI (port 5432, for the one-off migrate/seed below) and the **pooler** URI (port 6543, for the Vercel serverless app).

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
2 facilities · 4 locations · 4 departments · 6 users · 6 roles
(115 permissions) · 5 tasks (10 history events) · 3 notifications ·
2 workflow templates · audit chain OK. If it fails, do NOT point the
live app at the database.

## 3. Set environment variables on the Vercel project (production)

Vercel project: `healthos` (Git-linked to `Rtumma756/healthos` —
project id to be recorded here once created). Set, production only:

- `DATABASE_URL` — the **pooler** connection string (port 6543)
- `MFA_ENCRYPTION_KEY` — a fresh random passphrase (encrypts TOTP secrets at rest)
- `AUTH_PROVIDER` — `local` (the Phase 1 live path). Do NOT set
  `supabase` until the Supabase Auth path is verified live (step 6).

For the Supabase Auth path (later, after step 6 verification):

- `NEXT_PUBLIC_SUPABASE_URL` — the Project URL from Project Settings → API
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` — the `anon` `public` key

## 4. Enable email confirmation in Supabase Auth (for the Supabase path)

Dashboard → Authentication → Providers → Email: **Confirm email ON**.
Supabase Auth is only used when `AUTH_PROVIDER=supabase`; the local
path does not use Supabase Auth at all.

## 5. Deploy

Pushing to `main` deploys automatically (Git-linked project). After
setting the env vars, redeploy once from the Vercel dashboard
(Deployments → ⋯ → Redeploy) or push an empty commit.

## 6. Verify live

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
