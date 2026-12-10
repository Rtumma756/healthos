# HealthOS — Stage D: final polish, regression, Preview deploy (design-system migration)

Dec 10, 2026. Branch `redesign/design-system-migration`. Builds on Stages A–C.
No production/main touched; no merge. Branch pushed to origin (authorized —
creates a Vercel Preview; main untouched).

## 1. ConfirmDialog on destructive flows (brief §7 — new in Stage D)

Stage C deliberately added no confirmation (none existed). Stage D adds the
registry `ConfirmDialog` to every destructive flow in the app, via a new
optional `confirm` prop on the shared `ActionForm`
(`src/components/action-form.tsx`): when set, the submit button becomes
`type="button"` with `aria-haspopup="dialog"`, opens the dialog, and on
confirm calls `requestSubmit()` on the same form — the **same server action
runs with the same FormData** (hidden ids and the reason the user already
typed stay in the form). UI-only: no action, permission, redirect, or
validation changed; the server still rejects a missing reason. The dialog's
confirm button is `tone="danger"` red when the form is `tone="danger"`.
Focus moves into the panel on open and back to the trigger on close (registry
Dialog behaviour); Escape / overlay click cancels.

| # | Flow | Where | Confirm copy (what the dialog says) |
|---|---|---|---|
| 1 | Delete facility | `facilities/page.tsx` (`deleteFacilityAction`, was already `tone="danger"`) | "Delete {name}?" — permanently deletes the facility + its locations/departments; blocked while tasks exist; written to the audit log. |
| 2 | Cancel referral | `clinics/referrals/[id]/page.tsx` (`cancelReferralAction`, now `tone="danger"`) | "Cancel this referral?" — closes the referral with the entered reason, stops its running workflow; a cancelled referral can be reopened later. |
| 3 | Cancel workflow | `workflows/[id]/page.tsx` (`cancelWorkflowAction`, now `tone="danger"`) | "Cancel this workflow?" — stops at the current step with the entered reason; cannot be resumed, a new instance would have to be started. |
| 4 | Reject outbound update | `integrations/[id]/page.tsx` (`rejectOutboundUpdateAction`, now `tone="danger"`) | "Reject this outbound update?" — never sent; stays visible in the decided list with the entered reason. |
| 5 | Reject voice draft | `voice/calls/[id]/page.tsx` (`reviewVoiceDraftAction`, decision=rejected, now `tone="danger"`) | "Reject this draft?" — no follow-up task is created; the call is closed as rejected after review. |

Exhaustiveness check: every `ActionForm` submit in the app was reviewed
(`grep submitLabel`, 60+ sites). The five above are the only delete/cancel/
reject actions. Deliberately NOT wrapped: "Disable connection" (reversible
toggle, Enable exists), "Mark observation closed" (reversible via Reopen),
"Complete"/"Close" actions (reversible via Reopen), task transitions
(Accept/Start/Complete/Escalate/Carry/Reassign — all reversible or
non-destructive state moves), and all create/save/approve/retry/send actions.
Verification: `npm run build` clean, `npm test` identical to baseline, and
code inspection that each dialog's `onConfirm` submits the same form (no
second action path exists). Live click-through of each dialog is owed to
independent QA / live-browser UAT (no live browser in this stage).

## 2. Responsive pass (390px / 768px / 1440px)

Method: code inspection of every route's layout classes + real headless
Chromium measurements against a local prod build
(`~/.cache/ms-playwright/chromium-1255`, Playwright-core script in
`/tmp/pwcheck/overflow.js` — measures `document.scrollWidth` vs
`innerWidth` and every interactive element's rendered height) + screenshots
of the hero and sign-in at all three widths
(`/tmp/stage-d-shots/home-{390,768,1440}.png`,
`auth-signin-{390,768,1440}.png`, plus a re-shot `home-390-v2.png` after the
touch-target fix).

Findings — all fixed except the noted cosmetic item:

- **No horizontal overflow anywhere**: `scrollWidth == innerWidth` at 390 /
  768 / 1440 on `/`, `/auth/signin`, `/auth/mfa`, and `/app` (which 307s to
  sign-in when signed out). Screenshots confirm no clipping at any width.
- **Tables**: all 16 `<table>`s in the app accounted for — 15 use
  `.hos-responsive` and stack into labelled cards below 600px; the 16th is
  the Settings capability matrix (see §3).
- **Detail rails**: every detail page uses
  `min-[840px]:grid-cols-[minmax(0,1fr)_320px]` — single column below 840px,
  rail beside the content above; `minmax(0,1fr)` prevents content blow-out.
- **Dashboard KPIs** (`/app/page.tsx`): `grid-cols-2` at 390px → 4 cards in
  2 columns; measured, no overflow, figures fit.
- **Hero**: header nav hides Clinic/LTC links below 600px; CTAs wrap;
  mockup stats are `grid-cols-2` below `sm`, 4-across above. Cosmetic only:
  at 1440px the mockup stat label "Voice calls" wraps onto two lines inside
  its tile (tile ~86px wide) — a graceful wrap, not clipping; left as-is.
- **App nav**: section nav is a contained `overflow-x-auto` strip with
  `whitespace-nowrap` — the strip scrolls, the page never overflows.
  Accepted as a standard nav pattern (same class of exception as §3, but
  for navigation rather than a data table).

## 3. Settings capability matrix — accepted exception (decision 2)

Confirmed by inspection: the matrix keeps its `overflow-x-auto` wrapper
(`settings/page.tsx:58`, table `min-w-[640px]`) and the *page* has no
horizontal overflow at 390px (verified by the scrollWidth measurement —
the wrapper scrolls internally). Stacking would destroy the role × resource
comparison the matrix exists for. It has a screen-reader caption and
`scope="col"` / `scope="row"` headers (Stage C). Recorded as accepted.

## 4. Accessibility pass (WCAG 2.2 AA target)

Contrast is per the verified tokens (Stage A TOKEN-VERIFICATION.md); the
fixes below are what Stage D found on top of that:

- **Table header contrast (FIXED, 19 sites)**: every `thead` row used
  `text-ink-3` (`#8a94a6`, 3.06:1 — below 4.5:1 for 13px semibold header
  text). All changed to `text-ink-2` (`#5b6577`, 5.88:1 on white) across
  16 files. Same fix for the stacked-card `data-label` in
  `.hos-responsive td::before` (`globals.css`).
  - Remaining `text-ink-3` uses are deliberately kept: input placeholders
    (not counted as text under WCAG), the `aria-hidden` breadcrumb
    separator (decorative), and hero meta footnotes/disclosures (the token
    doc's documented "meta text only" allowance).
- **Touch targets — real 44px, not nominal (FIXED, 51 sites)**: the
  headless measurement caught what code inspection could not — elements
  with Tailwind `min-h-11` rendered at **41px**, not 44px. Root cause:
  `globals.css` sets `html { font-size: 15px }`, and Tailwind v4 spacing
  is rem-based, so `min-h-11` = 11 × 0.25 × 15px = **41.25px**. Every
  `min-h-11` on an interactive control (51 sites: ActionForm submit,
  Primary/Secondary buttons, ListToolbar controls, wizard buttons, nav
  pills, tab links, sign-out, auth buttons) is now `min-h-12` =
  12 × 0.25 × 15px = **45px**. Re-measured: no button/input/select/link
  control renders below 44px on any tested page/width. (`.hos-field` /
  `.hos-chip` were already true 44px — plain-CSS `min-height: 44px`,
  unaffected by rem.)
- **Registry `.ds-btn` base is 40px (FIXED, app-side)**: the ConfirmDialog
  buttons use `.ds-btn` (40px). Fixed with an app-owned override in
  `globals.css` (`.ds-btn { min-height: 44px }`) — the synced
  design-system files stay byte-identical to the registry, same precedent
  as the `.ds-pill-wrap` override. This also lifts the other `.ds-btn`
  uses (AI recommendation, action menu). The registry `.ds-cal-nav`
  (32px) is untouched — the calendar component is not used anywhere in
  the app (only `formatCalendarDate` imports exist); flagged for the
  registry, not this stage.
- **Small text links (measured, accepted)**: after the fix the only
  sub-44px interactive elements on the measured pages are text links —
  brand "HealthOS" (26px), hero nav links (26px after a `py-1` bump, was
  19px — now ≥ the 24px WCAG 2.2 AA 2.5.8 minimum), auth brand (30px),
  and "← Back to the homepage" (15px, an inline link inside a paragraph —
  WCAG inline exception). Text links are not 44px touch targets by
  design; all meet the 24px AA minimum except the inline back-link,
  which the inline exception covers.
- **Unlabelled control (FIXED, 1 site)**: the task Reassign `<select>`
  (`tasks/[id]/page.tsx`) had no label — now has
  `<label htmlFor="reassign-assignee">Reassign to</label>`.
  Audit re-check: every other form control in the app is labelled — the
  audit From/To date inputs are wrapped in implicit `<label>`s, the
  observation edit checkboxes are wrapped in `<label class="hos-chip">`,
  all wizard fields use `htmlFor`/`id`, ListToolbar search/selects use
  `aria-label`, and the integrations reject reason uses an `sr-only`
  label.
- **Icon-only buttons**: the only icon-only buttons in the app are the
  registry calendar prev/next (`aria-label="Previous/Next month"`) and
  toast dismiss (`aria-label="Dismiss notification"`) — all named. The
  calendar is unused in the app (see above).
- **Keyboard / focus**: global `:focus-visible` 2px blue outline with
  2px offset (`globals.css`); registry components carry their own
  `:focus-visible` rules; tab order follows DOM order on every page
  (no positive tabindex anywhere — verified by grep); nav uses
  `aria-current="page"`, tabs use `aria-current`/`aria-selected`,
  steppers use `aria-current="step"`, the dialog traps focus in-panel
  and returns it to the trigger.
- **Status never colour alone**: spot-checked every module — all statuses
  render as `StatusPill`/`taskPill`/pill text (never a bare colour dot);
  wizard chips carry `aria-pressed` + border + bold text, not colour
  alone; workflow steps carry number/check + label.
- **Reduced motion**: verified — `globals.css` kills all animations/
  transitions under `prefers-reduced-motion: reduce`; the registry
  `components.css` does the same for every animated component including
  `.ds-dialog-panel`; the dialog reads `useReducedMotion()` and sets
  `data-motion="reduced"`; the new ConfirmDialog adds no animation of
  its own (it reuses the registry panel animation).
- **Cannot-fix / still open**: none found that blocks the AA target.
  `tsconfig.tsbuildinfo` is tracked in git and re-dirtied by every
  build (pre-existing repo hygiene, not a Stage D change) — reverted
  before commit; suggest adding it to `.gitignore` in a later cleanup.

## 5. Performance

No new dependencies (package.json / lock identical to main — verified by
`git diff main...HEAD -- package.json package-lock.json`, empty). No new
images — `public/hero-clinic.jpg` is 29 KB. First-load JS is from
`.next/diagnostics/route-bundle-stats.json` (uncompressed bytes; gzip is
roughly a third).

| | main (f4f5ae3) | branch (Stage D) | delta |
|---|---|---|---|
| Routes | 39 | 39 | same (38 pages + `/_not-found`) |
| Total first-load JS (sum of all routes, uncompressed) | 19,048 kB | 19,794 kB | +746 kB (+3.9%) |
| Total `.next/static` on disk | 1,250,916 B | 1,300,567 B | +49,651 B (+4.0%) |
| Hero `/` | 454 kB | 488 kB | +34 kB (mockup + stagger) |
| Typical app route | 489–491 kB | 499–501 kB | +10 kB (shared client components) |
| Routes that previously lacked the shared client bundle (departments, facilities, documents/new, tasks/new, workflows/new, reports, settings, organisations, handovers/new, voice/new) | 456–462 kB | 497–503 kB | +40 kB |
| Heaviest route `/app/ltc/observations/new` | 929 kB | 968 kB | +39 kB (wizard was already heaviest on main) |
| Auth routes | 457–461 kB | 458–461 kB | +0.4 kB |

Reading: the increase is the design-system client bundle (Dialog/
ConfirmDialog, Timeline, shared components) now shipping on every route —
expected for the migration, no route grew by more than 43 kB, and no new
heavy dependency or image was added. Not a material degradation.
Main comparison built from a clean worktree of `main` @ f4f5ae3
(`~/workspace/healthos-main-wt`, same `node_modules` — deps identical;
first `npm ci` there failed on a transient TLS abort in the
`@prisma/engines` postinstall, retried via a plain copy of the branch's
identical `node_modules`).

Build note: one intermediate branch build (run while `/tmp` was 100% full
from another worktree) completed with exit 0 through a pipe but left
`.next` without `BUILD_ID`, so `next start` refused it. Rebuilt cleanly
after freeing `/tmp`; the final build has a valid `BUILD_ID` and serves.
Lesson recorded: never trust a piped build's exit code — `npm run build |
tail` returns tail's status. Final build was run with its exit code
captured to a log file.

## 6. Regression

- `npm run build`: clean, exit 0 (captured, BUILD_ID `mgIIioivjJdUb0mztfDYF`).
  38 page routes + 7 API routes + `/_not-found`, same as Stages A–C.
- `npx tsc --noEmit`: clean, 0 errors.
- `npm test`: **7 failed / 21 passed / 180 skipped (208 total)** —
  identical to the Stage A–C baseline. All 7 failures are the pre-existing
  `tests/seed.test.ts` DB failures (TEST_DATABASE_URL unreachable from
  this VM). No new failures. (Run twice on final code — once before and
  once after the `min-h-12` change; same counts both times.)
- `git diff --stat` (Stage D worktree vs HEAD 5bcb6e3): 37 files,
  +206/−83. No changes under `src/app/api`, `src/lib/auth*`,
  `src/lib/permissions*`, `prisma/`, or seed data. No changes to the
  vendored design-system files (registry stays byte-identical).
- Registration / patient chart / appointment scheduling: still unbuilt
  (no routes created), per decision 3.

## 7. Preview deploy

- Branch `redesign/design-system-migration` pushed to origin (commit
  `129a436fc501724565d782b167f8160c1b65f039`). Main untouched, no merge.
- Vercel project `prj_gnz5OrzM41prXNtKpfTOWSza0Hcw` is Git-linked to
  main, so the branch push auto-created a Preview deployment.
- Preview deployment: **ID `dpl_5EBs4yyRWcUZ5cm7mS9Q37Sxf8dH`**, state
  `READY`, URL **https://healthos-1p19h7xrh-rtumma756.vercel.app**
  (commit `129a436…`, branch `redesign/design-system-migration`,
  creator `rtumma756`). Inspector:
  https://vercel.com/rtumma756/healthos/5EBs4yyRWcUZ5cm7mS9Q37Sxf8dH
  Found via the Vercel connector `list_deployments` filtered by
  project + branch + SHA — URL not guessed.
- Smoke check (local prod build, port 3210): hero `200` and the served
  HTML contains "Less administration."; `/auth/signin` `200`;
  `/app` `307` → `/auth/signin` (signed-out redirect, as designed).
- Smoke check (Preview, live): hero `200`, page contains
  "Less administration."; `/auth/signin` `200`. Fetched with curl —
  no live-browser UAT in this stage; the parent agent owns that step.

## 8. Still open / for independent QA

- Live click-through of the five ConfirmDialog flows (open → cancel →
  stays; open → confirm → same action runs, same result message) — needs
  a signed-in browser; the DB is unreachable from this VM, so it could
  not be exercised here. Highest-value QA item from this stage.
- Live-browser UAT at 390px on signed-in routes (dashboard, a list with
  a stacked table, Settings matrix scroll, a wizard) — the headless
  checks here cover the public pages only; signed-in pages were verified
  by code inspection + the scrollWidth harness on the redirect, not by a
  rendered signed-in session.
- Cosmetic: hero mockup "Voice calls" stat label wraps at 1440px (§2).
- Repo hygiene (pre-existing): add `tsconfig.tsbuildinfo` to
  `.gitignore` — it is tracked and every build dirties it.
- Registry note (not this app): `.ds-cal-nav` buttons are 32px and the
  registry `.ds-btn` base is 40px — the app overrides the latter; if the
  registry is ever the source of truth for touch targets, fix both there.
