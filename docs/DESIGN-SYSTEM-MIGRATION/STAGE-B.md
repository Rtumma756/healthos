# HealthOS — Stage B: hero / navigation / dashboard / auth (design-system migration)

Dec 10, 2026. Branch `redesign/design-system-migration`. Builds on Stage A
(blue tokens + shared components). No production/main touched; no push,
merge, or deploy.

## What changed

- **Hero (`src/app/page.tsx`)** — reference-hero.jpg visual direction:
  two-column hero (copy left, scene right), eyebrow pill, headline
  "Less administration. More time for care." (navy + blue, teal underline
  on "care."), CTAs "Explore Demo" → `/auth/signin` and "How It Works" →
  `#how-it-works`. Header nav: Clinic Operations / Long-Term Care (both →
  `/auth/signin`, sign-in required) + How It Works (anchor) + Sign In pill.
  Photographic scene: `public/hero-clinic.jpg`, a crop of the supplied
  reference (clinician + plant + laptop; the reference's own mockup screen
  is cropped out). Dashboard mockup is built from real components and
  REAL seed figures only — Referrals 5 · Voice calls 7 · Observations 6 ·
  Handovers 3 (seed.ts ~1829) and queue rows REF-1045 open/urgent,
  REF-1042 open, REF-1046 completed (real seed statuses). The reference's
  invented numbers (12/6/8/5, RFL-1042/1043/1044) appear nowhere.
  Workflow strip: the 5 steps with the existing page's descriptions,
  staggered fade-up (`.hos-stagger` in globals.css, disabled by the
  existing prefers-reduced-motion rule). "What's inside" modules +
  demo-tenant counts line kept; PHIPA-gates footer note verbatim.
  Synthetic-data disclosure kept in three places (under CTAs, on the
  mockup, under the workflow strip).
- **Navigation + layout (`src/app/app/layout.tsx`, new
  `src/app/app/app-nav.tsx`)** — same nav items, routes and permissions
  (server-filtered exactly as before). New: route-based active states
  (`aria-current="page"`, accent tint + underline — status never colour
  alone), module switcher active state follows the route (was hardcoded
  to Clinic), and an `AppBreadcrumb` ("Dashboard / … / current page") on
  every app screen. Unread-notification badge unchanged (a number).
- **Dashboard (`src/app/app/page.tsx`)** — rebuilt attention-first:
  "Needs your attention" (overdue referrals with SLA label, escalated
  tasks, overdue tasks, escalated observations, compiled handovers,
  voice drafts awaiting review — max 6, each with its action link);
  four KPI cards (open referrals, open tasks, observations awaiting
  review, handovers needing attention) each linking to its source list;
  "Upcoming appointments" (booked `ClinicAppointmentReference` rows,
  linked to their referral) and "Recently completed" (Timeline of
  completed referrals + done tasks). All reads go through the existing
  service lists (`listReferrals`, `listObservations`, `listHandovers`,
  `listVoiceCallsNeedingReview`) so role/facility scoping is unchanged;
  a section the role cannot read is omitted, never shown as zero.
- **Auth (`src/app/auth/ui.tsx` only)** — visual restyle: ice wash,
  navy brand with a blue "+" mark, rounded card. No auth logic, MFA
  flow, or route changed. Shell now states "Accounts are provisioned by
  your Organization Admin — there is no self-registration."
- **CSS (`src/app/globals.css`)** — `.hos-hero-wash` (the single
  permitted hero-only gradient, #FFFFFF → #EFF7FF) and `.hos-stagger`
  entrance animation. All app surfaces stay flat.

## TEMPLATES.md P2 divergence (knowingly)

P2 assumes social login + "Create account" + "Forgot password?".
HealthOS has none of these: sign-in only, admin-provisioned accounts,
no self-registration, no social login. The auth shell follows P2's
structure (logo → two fields → one heavy CTA) and states the
admin-provisioned rule instead of offering a sign-up link that does
not exist. Adding registration/social login would be new auth
functionality, not a restyle — needs a user decision (see Route
Inventory §3.1).

## Verification

- `npm run build`: clean, exit 0, all 38 routes listed.
- `npx tsc --noEmit`: clean, 0 errors.
- `npm test`: **7 failed / 21 passed / 180 skipped (208 total)** —
  identical to the Stage A baseline. All 7 failures are the pre-existing
  `tests/seed.test.ts` DB failures (TEST_DATABASE_URL / Supabase direct
  Postgres unreachable from this VM); no new failures.
- `git diff --stat`: no changes under `src/app/api`,
  `src/lib/auth*`, `src/lib/permissions*`, `prisma/`, or seed data.

## Decisions owed before Stage C

1. Registration / patient-resident screen / appointment scheduling:
   still no routes (Route Inventory §3) — Stage C must not invent them
   without a user decision.
2. The hero mockup queue is static seed copy (REF-1045/1042/1046); if
   Stage C wants it live, it needs a public (signed-out) data source —
   today the hero is a static page and must stay that way unless the
   user approves a signed-out query.
3. `loading.tsx` / `error.tsx` / `not-found.tsx` still do not exist
   (per-page states only) — a Stage C decision if route-level states
   are wanted.
