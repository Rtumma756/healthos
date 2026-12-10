# HealthOS — Route Inventory (Stage A, redesign/design-system-migration)

Generated Dec 10, 2026 from `find src/app -name 'page.tsx'` (38 page routes).
Branch: `redesign/design-system-migration` @ main f4f5ae3. API routes under
`src/app/api/*` are NOT UI and are excluded by design. There are no
`loading.tsx`, `error.tsx`, or `not-found.tsx` files anywhere in `src/app`
— loading / error / empty states are per-page (see §3).

## 1. Every page route (file → URL → purpose)

| # | File | URL | Purpose |
|---|------|-----|---------|
| 1 | `src/app/page.tsx` | `/` | Public landing / hero — clinical-operations story (referral → follow-up), canonical demo-tenant counts |
| 2 | `src/app/auth/signin/page.tsx` | `/auth/signin` | Sign in (email + password) |
| 3 | `src/app/auth/mfa/page.tsx` | `/auth/mfa` | Two-factor check (TOTP / backup code) after sign-in |
| 4 | `src/app/auth/mfa/setup/page.tsx` | `/auth/mfa/setup` | MFA enrolment (TOTP setup + backup codes) |
| 5 | `src/app/app/page.tsx` | `/app` | Main dashboard — greeting, facility count, KPI cards, next-best actions |
| 6 | `src/app/app/audit/page.tsx` | `/app/audit` | Audit log (append-only hash-chained events; CSV export behind MFA step-up) |
| 7 | `src/app/app/clinics/page.tsx` | `/app/clinics` | Clinic Operations — referral list (intake + triage) |
| 8 | `src/app/app/clinics/referrals/[id]/page.tsx` | `/app/clinics/referrals/[id]` | Referral detail + triage workflow + audit history |
| 9 | `src/app/app/departments/page.tsx` | `/app/departments` | Departments (teams inside each facility) |
| 10 | `src/app/app/documents/page.tsx` | `/app/documents` | Documents list (review queue) |
| 11 | `src/app/app/documents/new/page.tsx` | `/app/documents/new` | Upload a document |
| 12 | `src/app/app/documents/[id]/page.tsx` | `/app/documents/[id]` | Document detail — extracted vs verified field review |
| 13 | `src/app/app/facilities/page.tsx` | `/app/facilities` | Facilities list (clinics + care homes) |
| 14 | `src/app/app/facilities/[id]/page.tsx` | `/app/facilities/[id]` | Facility detail (tasks, locations, departments) |
| 15 | `src/app/app/inbox/page.tsx` | `/app/inbox` | Inbox — messages / documents / tasks triage |
| 16 | `src/app/app/integrations/page.tsx` | `/app/integrations` | Integrations list (external systems, manual-only sync) |
| 17 | `src/app/app/integrations/[id]/page.tsx` | `/app/integrations/[id]` | Integration connection detail |
| 18 | `src/app/app/integrations/[id]/jobs/[jobId]/page.tsx` | `/app/integrations/[id]/jobs/[jobId]` | Single sync-job detail |
| 19 | `src/app/app/locations/page.tsx` | `/app/locations` | Locations (floors / rooms inside facilities) |
| 20 | `src/app/app/ltc/page.tsx` | `/app/ltc` | LTC Operations — observations list |
| 21 | `src/app/app/ltc/observations/new/page.tsx` | `/app/ltc/observations/new` | Record an observation |
| 22 | `src/app/app/ltc/observations/[id]/page.tsx` | `/app/ltc/observations/[id]` | Observation detail + audit history |
| 23 | `src/app/app/ltc/handovers/page.tsx` | `/app/ltc/handovers` | Shift handovers list |
| 24 | `src/app/app/ltc/handovers/new/page.tsx` | `/app/ltc/handovers/new` | Compile a shift handover |
| 25 | `src/app/app/ltc/handovers/[id]/page.tsx` | `/app/ltc/handovers/[id]` | Handover detail ("Today in one line", derived live) |
| 26 | `src/app/app/notifications/page.tsx` | `/app/notifications` | Notifications list (+ "Mark all as read") |
| 27 | `src/app/app/organizations/page.tsx` | `/app/organizations` | Organisation detail / administration |
| 28 | `src/app/app/reports/page.tsx` | `/app/reports` | Reports & analytics (week / month / all-time) |
| 29 | `src/app/app/settings/page.tsx` | `/app/settings` | Settings — roles, session, MFA, PHIPA process gates |
| 30 | `src/app/app/tasks/page.tsx` | `/app/tasks` | Tasks list (filterable) |
| 31 | `src/app/app/tasks/new/page.tsx` | `/app/tasks/new` | Create a task (optionally from an inbox message) |
| 32 | `src/app/app/tasks/[id]/page.tsx` | `/app/tasks/[id]` | Task detail (incl. carried-forward state) |
| 33 | `src/app/app/voice/page.tsx` | `/app/voice` | Voice calls list (simulated calls only) |
| 34 | `src/app/app/voice/new/page.tsx` | `/app/voice/new` | Start a simulated call |
| 35 | `src/app/app/voice/calls/[id]/page.tsx` | `/app/voice/calls/[id]` | Call detail (direction, transcript) |
| 36 | `src/app/app/workflows/page.tsx` | `/app/workflows` | Workflow templates list |
| 37 | `src/app/app/workflows/new/page.tsx` | `/app/workflows/new` | Create a workflow template |
| 38 | `src/app/app/workflows/[id]/page.tsx` | `/app/workflows/[id]` | Workflow instance detail + audit history |

Shared shell: `src/app/app/layout.tsx` — signed-in app shell with the
role-filtered top navigation (Clinic Operations / LTC Operations module
switcher). `src/app/layout.tsx` is the root layout.

## 2. Brief §4 screen → actual route(s)

| Brief §4 screen | Route(s) | Notes |
|---|---|---|
| Login and registration | `/auth/signin`, `/auth/mfa`, `/auth/mfa/setup` | **No registration / signup route exists at all.** There is no `/auth/signup`, no self-registration, no social login. Accounts are provisioned by an admin; sign-in is the only entry. If Stage B+ needs a registration screen, it is new functionality, not a restyle — needs a user decision (see §3). |
| Main dashboard | `/app` | One route. |
| Patient and resident management | **No dedicated route.** Patients/residents are not a first-class screen: resident context lives inside `/app/facilities/[id]` (facility detail), `/app/ltc` (observations), and `/app/ltc/handovers/[id]`. Any "patient/resident" screen in the brief maps to those three routes, not to a patient chart. |
| Referral management | `/app/clinics`, `/app/clinics/referrals/[id]` | |
| Intake and triage | `/app/clinics` (triage is part of Clinic Operations), `/app/inbox` (intake triage) | No standalone intake route; triage lives on the referral detail page. |
| Appointment scheduling | **No route.** There is no calendar, booking, or scheduling page anywhere in the app. The new `Calendar` registry component (Stage A) is foundation only; a scheduling screen would be new functionality — user decision required. |
| Care coordination | `/app/workflows` (+ `/new`, `/[id]`), `/app/tasks` (+ `/new`, `/[id]`), `/app/inbox` | One brief item spans three route groups. |
| Long-term care operations | `/app/ltc`, `/app/ltc/observations/*`, `/app/ltc/handovers/*` | Six routes, one module. |
| Tasks and follow-ups | `/app/tasks` (+ `/new`, `/[id]`) | Follow-ups are tasks with carried-forward state; no separate follow-up route. |
| Documents and records | `/app/documents` (+ `/new`, `/[id]`) | |
| Notifications | `/app/notifications`, `/app/inbox` | |
| Reports and analytics | `/app/reports` | One route. |
| Administration and settings | `/app/settings`, `/app/organizations`, `/app/departments`, `/app/locations`, `/app/facilities` (+ `/[id]`), `/app/audit` | One brief item spans six route groups. |
| Error, loading and empty states | **No dedicated routes.** Implemented per page: `EmptyState` / `DbNotConnected` / `Callout` in `src/components/ui.tsx`, `Skeleton` in the design-system registry, and permission-denied `EmptyState`s on every gated page. No `loading.tsx` / `error.tsx` / `not-found.tsx` exist — a later stage may add them, but that changes Next.js behaviour, so it is a Stage B+ decision, not Stage A. |

## 3. Gaps and decisions needed before Stage B

1. **Registration does not exist.** The brief's "login and registration" screen
   cannot be restyled because there is no registration flow. Stage B should
   restyle `/auth/signin` (+ MFA) only, unless the user directs a new
   self-registration flow (new auth functionality, out of redesign scope).
2. **No patient/resident screen and no scheduling screen.** Both brief items
   have no route. Do not invent them in a restyle stage; if the user wants
   them, they are new features.
3. **No `loading.tsx` / `error.tsx` / `not-found.tsx`.** The brief's error /
   loading / empty-state item is currently per-page components only. Adding
   route-level files is a behaviour change — decide in Stage B.
4. **Hero figures are canonical seed counts** (`src/app/page.tsx`: 5 referrals ·
   7 voice calls · 2 facilities · 6 observations · 3 handovers, verified in
   `prisma/seed.ts`). The reference image's dashboard numbers (Referrals 12,
   In Triage 6, Scheduled 8, Follow-up 5, RFL-1042/1043/1044) are invented and
   must never be copied into the product.
