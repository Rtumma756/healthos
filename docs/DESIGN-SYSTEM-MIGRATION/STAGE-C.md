# HealthOS — Stage C: all remaining functional modules (design-system migration)

Dec 10, 2026. Branch `redesign/design-system-migration`. Builds on Stage A
(blue tokens + shared components) and Stage B (hero / nav / dashboard /
auth). No production/main touched; no push, merge, or deploy.

## What changed

### Shared layer (every module benefits)

- **Forms — one field class (`src/app/globals.css`, `.hos-field`,
  `.hos-label`, `.hos-chip`)**: every server-rendered form
  input/select/textarea now uses `.hos-field` (44px min-height,
  token border `#DCE7F2`, white surface, blue focus-visible ring)
  instead of the same 12-token Tailwind string pasted ~40 times;
  labels use `.hos-label`; wizard toggle chips (observation topics /
  flags / how-soon, edit-form checkbox chips) use `.hos-chip`
  (`aria-pressed` + blue border + ice tint when pressed — state is
  never colour alone). `inputCls` (`src/app/auth/ui.tsx`, used by the
  client forms) now resolves to `.hos-field` + the same focus ring.
- **44px touch targets everywhere**: `PrimaryButton` /
  `SecondaryButton` (`src/components/ui.tsx`), `ActionForm` submit,
  `ListToolbar` search/select/search-button, all wizard buttons and
  all list-page primary links went from `min-h-10` (40px) to
  `min-h-11` (44px).
- **PageHeader titles are navy** (`text-navy` on the `h1`) — the
  token-correct heading colour on every app screen.
- **`ActionForm` gains `tone="danger"`**: a destructive submit
  (facility delete) now renders red (`#DC2626`, white text 4.83:1)
  instead of looking like the primary action. No confirmation step
  was added — see "Deliberately left alone".
- **Tables**: a subtle ice row-hover on desktop
  (`table.hos-responsive tbody tr:hover`, ≥600px only — the stacked
  phone cards have no hover). The three tables that did not use the
  standard pattern (voice list `overflow-x-auto` + `min-w-[640px]`,
  integration sync-jobs table, sync-job records table) are now
  `hos-responsive w-full text-sm` with the standard thead
  (`border-b`, `text-ink-3`, semibold `th`) and `data-label` cells, so
  they stack into labelled cards below 600px like every other list.
- **Route-level loading / error / not-found states (new)**:
  `src/app/app/loading.tsx` (Skeleton header + toolbar + card,
  layout-preserving, `aria-busy`), `src/app/app/error.tsx` (client
  component: token-styled error card with the message, a "Try again"
  `reset` button and a dashboard link — no stack trace), and
  `src/app/app/not-found.tsx` (EmptyState + dashboard link). These
  are UI states only; no route behaviour changed. They are why the
  route count goes from 38 to 41 in the build output (the three
  files are not routes).

### Module by module

- **Referrals / clinics** (`clinics/page.tsx`, `clinics/referrals/[id]`):
  list was already token-correct (StatusPill, `hos-responsive`,
  ListToolbar) — unchanged apart from the shared field/button
  changes. Detail: task status and appointment status are now
  StatusPills (`taskPill`, new `appointmentPill`: Booked / Completed /
  Cancelled / No-show); workflow status is a pill; the follow-up list
  and the audit+task history are now the registry `Timeline`
  (time / title / detail, PersonCell in the detail slot). The
  Extracted-vs-Verified field treatment (dashed + "Extracted" vs
  solid + "✓ Verified") is unchanged.
- **Departments / Locations** (`departments/page.tsx`,
  `locations/page.tsx` + forms): tables and toolbars were already
  standard; the create forms now use `inputCls` → `.hos-field`
  (44px) via the shared change. No other change.
- **Organizations** (`organizations/page.tsx`): user status was
  plain text (`active` / `invited` / `suspended`) — now a StatusPill
  (Active / Invited / Suspended) with the MFA state as separate text
  beside it. People table and details rail otherwise unchanged.
- **Facilities** (`facilities/page.tsx`, `facilities/[id]`): list
  cards unchanged; the Delete submit is now `tone="danger"`.
  Detail tables were already `hos-responsive` with `taskPill` /
  `priorityPill`.
- **Documents** (`documents/page.tsx`, `documents/[id]`,
  `documents/new` + upload-form): list unchanged apart from shared
  changes (the "Past retention — review" flag keeps its text label).
  Detail: linked workflow/task statuses are now pills; AI-job
  statuses are now pills (Succeeded / Failed / Needs review /
  Running); the audit history is now `Timeline`. The extracted-field
  review treatment (dashed "Extracted" vs solid "✓ Verified",
  per-field Verify form, confirm-then-file gating) is unchanged —
  human review stays mandatory, nothing auto-applies.
- **Inbox** (`inbox/page.tsx`): already standard (kind pills,
  `hos-responsive`, ListToolbar). Shared button/field changes only.
- **Integrations** (`integrations/page.tsx`, `[id]`, `[id]/jobs/[jobId]`):
  sync-jobs and records tables normalised to `hos-responsive` (see
  above). Job detail: audit history is now `Timeline`; the retry-chain
  "Retried by a later job (status)" text is now a StatusPill.
  Outbound approval queue, simulate-failure control, and all
  approval gating unchanged.
- **LTC** (`ltc/page.tsx`, `ltc/observations/*`,
  `ltc/handovers/*`): list unchanged apart from shared changes.
  Observation detail: task status is now `taskPill`; workflow status
  is now a pill; history is now `Timeline`. The edit-history
  (versions) list is deliberately left as a plain list — it is a
  version record, not an event timeline. Handover detail: escalation
  status and attention level ("Escalated"/"Watch" plain text) are
  now StatusPills; carried-over task status is now `taskPill`;
  history is now `Timeline`. Observation wizard: chips are now
  `.hos-chip`, fields `.hos-field`, buttons 44px; the 3-step flow,
  push-to-talk dictation, confirm step, and follow-up step are
  unchanged. Handover compile form: fields are now `.hos-field`.
- **Notifications** (`notifications/page.tsx`): already standard
  (Unread pill, ListToolbar, per-item "Mark as read"). Shared
  changes only.
- **Reports** (`reports/page.tsx`): Figure cards now use the
  registry KPI classes (`ds-card`, `ds-kpi-label`, `ds-kpi-figure`
  in navy with tabular numerals, `ds-asof` hint) and carry an
  `aria-label` ("label: value"); module and period tab links now
  carry `aria-current="page"` on the active tab; the follow-up list
  is now `Timeline`. All figures are still derived on read and link
  to the same filtered lists.
- **Settings** (`settings/page.tsx`): the capability matrix now has
  a screen-reader caption and `scope="col"` / `scope="row"` headers.
  The `overflow-x-auto` wrapper is kept deliberately (see below).
- **Tasks** (`tasks/page.tsx`, `tasks/new` + task-form,
  `tasks/[id]`): list unchanged apart from shared changes. Detail:
  every linked-record status in the "From:" line (document /
  workflow / observation / task / sync job / voice call / referral)
  is now a StatusPill via small local helpers; the task-event history
  and the audit history are now `Timeline` (event detail text kept
  in the detail slot). Task form uses `inputCls` → `.hos-field`.
- **Voice** (`voice/page.tsx`, `voice/new` + voice-wizard,
  `voice/calls/[id]`): list table normalised to `hos-responsive`
  (see above). Call detail: extracted-field status
  (`extracted | verified | corrected | rejected`) is now a pill
  ("Extracted — needs review" / Verified / Corrected / Rejected)
  next to the confidence; linked-task status is now `taskPill`;
  history is now `Timeline`. The wizard (Choose → Run → Review
  draft) is unchanged in flow; its fields/buttons/chips are now the
  shared 44px classes. The deterministic draft preview and the
  confirm/correct/reject review gate are unchanged.
- **Workflows** (`workflows/page.tsx`, `workflows/new`,
  `workflows/[id]`): list unchanged apart from shared changes
  (the start-instance facility select is now `.hos-field`). Detail:
  linked document/task statuses are now pills; history is now
  `Timeline` (step note kept in the detail slot). The step list
  (done = green `✓`, current = blue, future = muted) is unchanged —
  each step carries its number/check and label, never colour alone.
- **Audit** (`audit/page.tsx`): Export CSV link and the From/To
  date inputs are now 44px. Chain-status pill, filters, and the
  audit-of-audit write are unchanged.

## Loading / error / not-found decision

Added, as the brief's error/loading/empty-states item allows:
`src/app/app/loading.tsx`, `error.tsx`, `not-found.tsx` (see Shared
layer above). Per-page `EmptyState` / `DbNotConnected` / `Callout`
states are unchanged and still carry the empty/denied cases;
route-level files only cover the loading, crash, and unknown-route
cases the per-page components cannot. No `loading.tsx` / `error.tsx`
exists at the root — only under `/app`, so the public hero and auth
screens are unaffected.

## Deliberately left alone

- **No new confirmations.** No destructive flow in the app
  confirms today (no `confirm()` anywhere), so there was nothing to
  convert to `ConfirmDialog`, and adding a confirmation step to the
  facility delete (or to cancel/reject flows) would change behaviour,
  not presentation. The delete button is now visually destructive
  (`tone="danger"`) instead. Whether destructive actions should get
  a `ConfirmDialog` step is a Stage D / QA decision.
- **No new screens.** There is still no registration route, no
  patient/resident chart route, and no appointment scheduling route
  (Route Inventory §3) — none were created. The brief items map to
  the same routes as Stage A: patient/resident context stays in
  facility detail / LTC / handovers; "appointment scheduling" stays
  the booked-appointment references on the referral detail and
  dashboard (HealthOS records booked slots as reported; it does not
  book into any scheduling system).
- **No logic changes.** No file under `src/app/api`,
  `src/lib/auth*`, `src/lib/permissions*`, `prisma/`, or seed data
  was touched (verified with `git diff --stat`). All queries,
  permissions, role/facility scoping, wizards, upload flows,
  MFA/audit behaviour, and AI review gates are exactly as before.
- **Settings matrix keeps its horizontal scroll container.**
  The capability matrix is inherently wide (one column per resource);
  at 390px it scrolls inside its own `overflow-x-auto` container
  with a caption and scoped headers, so the *page* never overflows.
  Restructuring it into stacked cards would lose the
  role × resource comparison the matrix exists for.
- **No registry change.** No token change was needed, so nothing in
  `~/workspace/design-system/` was touched and no re-sync was run.
  The shared `.hos-field` / `.hos-chip` classes live in the app's
  own `globals.css`, not in the vendored registry CSS, so a future
  sync cannot wipe them.
- **Extracted-vs-Verified and AI-review treatments unchanged**
  everywhere (documents, referral detail, voice draft): dashed
  border + "Extracted" vs solid border + "✓ Verified", human review
  mandatory, nothing auto-applies.
- **Animation**: none added beyond the existing `.hos-stagger` /
  `.fade-in` and the registry components' own motion, all disabled
  under `prefers-reduced-motion` by the existing rules.

## Verification

- `npm run build`: clean, exit 0. All 38 page routes listed (1 root
  + 3 auth + 34 `/app` lines: `/app` itself + 33 sub-routes), plus
  7 API routes and `/_not-found`. The 3 new route-level state files
  (`loading`, `error`, `not-found`) are not routes and add no route
  lines.
- `npx tsc --noEmit`: clean, 0 errors.
- `npm test`: **7 failed / 21 passed / 180 skipped (208 total)** —
  identical to the Stage A/B baseline. All 7 failures are the
  pre-existing `tests/seed.test.ts` DB failures (TEST_DATABASE_URL /
  Supabase unreachable from this VM); no new failures.
- `git diff --stat`: no changes under `src/app/api`,
  `src/lib/auth*`, `src/lib/permissions*`, `prisma/`, or seed data.

## Decisions owed before Stage D

1. Should destructive actions (facility delete, referral/workflow
   cancel, outbound reject) get a `ConfirmDialog` step? Stage C
   deliberately did not add one (no confirmation exists today).
2. The settings capability matrix keeps an `overflow-x-auto`
   container at 390px — confirm that is acceptable, or direct a
   stacked-cards redesign.
3. Registration / patient chart / appointment scheduling remain
   unbuilt by design (Route Inventory §3) — still needs a user
   decision if wanted.
