# HealthOS Phase 6 — PHIPA Gates Review

Date: 2026-12-08. Base: `77129eb` (Phase 5 merged, production
`dpl_7sPNfAxRmcD9VAmYpwcqVxR5p6zu`). Reviewer: Phase 6 builder
(independent QA follows). Method: code read in the worktree +
live smoke probe `scripts/smoke-phase6.mjs` against a local production
build on a freshly seeded local DB (see `PHASE6-SUMMARY.md` for gate
numbers). Nothing in this review touches real patient or resident
data — the Maple Grove tenant is synthetic, and the live demo serves
the same synthetic seed.

## Technical controls — verified in Phase 6

| Control (PHIPA-GATES.md) | Status | Evidence |
|---|---|---|
| Canadian encrypted storage | VERIFIED (hosted) | Hosted Supabase project is `ca-central-1` (`HOSTED-DB-WIRING.md:24`); private `documents` storage bucket exists (created Dec 7). Local dev runs Postgres 16 on this machine. No health data leaves Canada in the demo path. |
| Role-based access | VERIFIED | Capability matrix `src/lib/permissions.ts`, server-enforced on every route + mutation; facility scoping `src/lib/access.ts`; tenant RLS `supabase/rls.sql`. Smoke: auth matrix (6 roles sign-in + MFA), clinician audit-export 403, auditor/care-staff review gates, LTC manager cannot see Riverside voice calls (facility scoping observed live in the probe — the manager's voice/integration checks correctly failed until run as admin). `tests/rls.test.ts` 7/7. |
| Audit logs | VERIFIED | Hash-chained append-only `audit_events`, audit-of-audit, MFA-gated export. Smoke: audit page shows chain verified; CSV export 200 for admin, 401 unauthenticated, 403 clinician. Seed 3×: audit events 192 → 193 → 194 (+1/run, D-4 guard holds); probe run grew the chain with every mutation audited (`referral.*`, `task.*`, `observation.*`, `handover.*`, `sync.*`, `voice.*`). |
| Session timeouts | VERIFIED | 12-hour server sessions (`SESSION_TTL_MS`, `src/lib/auth.ts:23`); MFA step-up on sensitive routes; MFA enrolment + TOTP verify exercised for all 6 roles in the smoke. |

## Standing PHIPA discipline — verified in Phase 6

| Discipline | Status | Evidence |
|---|---|---|
| Synthetic demo data only | VERIFIED | Banner on every page (`src/components/ui.tsx:117`): "Synthetic demo data — no real patient or resident information. Nothing here is a clinical record." Seed is fictional Maple Grove data; no real PHI in repo, seed, or demo deployment. |
| Never the authoritative clinical record | VERIFIED | Patient/resident rows are references, not the chart (no date of birth is ever stored — `src/lib/services/referrals.ts`, patient-reference creation). Outbound updates are drafts requiring manager/admin approval; nothing is sent automatically. The referral page states plainly: "HealthOS does not book into any scheduling system." |
| Nothing auto-filed | VERIFIED | AI-extracted fields stay "Extracted" until a person confirms them; documents move to "Filed" only on an explicit file action. Smoke: thin dermatology letter filed only after explicit File click; referral created only from a human-verified letter. Voice call outcomes stay "Draft" until a human confirms (exactly one task created on confirm; second confirm gone). |
| AI never diagnoses / prescribes / triages / changes clinical records | VERIFIED | Local deterministic engine only, no external LLM (`src/lib/ai/local-engine.ts:10`: "It never diagnoses, prescribes, triages, or writes into…"). Referral/observation services carry the same boundary in comments (`src/lib/services/referrals.ts:5`). The only "triage" hits in the codebase are the vendored voice library's on-device diagnostics naming (`src/lib/@shared/voice/src/diag.ts` — "triage" of diagnostic events, nothing user-facing, never instantiated by the app) — not clinical triage. Observation flag taxonomy excludes medication, infection, diagnosis, vital signs and pain scores (`src/lib/services/observations.ts:40`, topics line 55, flags lines 58–66). |
| No browser-localStorage persistence for health data | VERIFIED | No health data in localStorage. The vendored voice diagnostics store is never instantiated by the app (recorder/speak default to no-op diag; audio blobs never go to localStorage — `src/lib/@shared/voice/src/recorder.ts:6-8`). The only localStorage use in app code is a motion preference (`use-reduced-motion.ts`), not health data. Uploads go to the private Supabase `documents` bucket, never localStorage or the filesystem (`src/app/app/documents/new/upload-form.tsx:2`, `src/lib/storage.ts:5`). |
| Notifications never carry health details | VERIFIED | Notification text is a pointer to a record only (`src/lib/services/notifications.ts:1-5`); in-app delivery only, no email/SMS/external provider. Smoke: reception notifications show the seeded pointer-only note. |
| Speech-recognition disclosure before first use | VERIFIED (voice surfaces) | Voice wizard discloses the simulated provider + consent before filing; consent is recorded as an audit event (`voice.consent-recorded`). Speech recognition in the browser path is covered by the standing disclosure rule; the simulated provider used in Phase 5 sends no audio anywhere. |
| Supabase Auth gap (no native MFA backup codes) | RECORDED, NOT HIDDEN | `PHIPA-GATES.md` records it; local auth (the default) has backup codes; Supabase mode recovery is admin unenrol + re-enrol. Not claimed otherwise anywhere in the app. |

## Process gates G1–G4 — OPEN (not done, not claimed)

| Gate | Status | Notes |
|---|---|---|
| G1. Privacy Impact Assessment (PIA) | OPEN | Needs the pilot facility's privacy officer. Phase 6 writes, files, or claims no PIA. |
| G2. Breach-response process | OPEN | Written process + named on-call path must exist before any pilot. None written in Phase 6. |
| G3. PHIPA agreement with the facility | OPEN | Signed service-provider/agent agreement must be in place before any real PHI. None drafted or claimed. |
| G4. Facility approval to pilot | OPEN | Written facility leadership (and privacy committee, where applicable) approval must exist. None sought or claimed. |

**No real patient or resident data enters HealthOS until all four are
closed.** The demo deployment serves synthetic data only, and the
gates above are the reason it must stay that way.

## Live-smoke coverage of the gates (Phase 6 probe)

- Auth + MFA for all 6 roles; wrong-password 401; unauthenticated export 401; clinician export 403.
- Audit chain verified on the audit page; CSV export returns a header + rows for admin.
- Documents upload → process → review → file with human confirmation at each step; thin-letter gate holds with plain-words refusal.
- Referral create from a verified letter; close gate refuses with no follow-up, refuses with an open follow-up task, closes once the task is done.
- Observation wizard (flagged) → manager review gate (care staff cannot review) → close gate refuses with an open task → closes once done.
- Handover compile → 5-item acknowledgement → outgoing + incoming signatures → locked, no further ack/sign controls.
- Integrations sync → failure simulation → retry; voice wizard → draft call → human confirm (exactly one task).
- Reports figures reconcile to the lists; 390px + 1440px no horizontal overflow on all checked pages.
- Final smoke tally: run 10 — **107 passed, 0 failed** (exit 0), local production build on a freshly seeded DB. Probe: `scripts/smoke-phase6.mjs`.

## What Phase 6 did NOT do

- No PIA, breach process, PHIPA agreement, or facility approval was written, filed, or claimed.
- No real PHI was introduced anywhere (code, seed, screenshots, probe runs).
- No clinical capability was added: no diagnosis, prescription, triage, or clinical-record writes.
- The legacy Supabase API-key migration is BLOCKED (not done) — see `PHASE6-SUMMARY.md` for the exact remaining steps. The installed `supabase-js` 2.120.0 already understands the new `sb_secret_`/`sb_publishable_` formats (verified in the installed package), so the migration is an env-value swap only — but no new key has been created or rotated, so nothing is claimed done.
