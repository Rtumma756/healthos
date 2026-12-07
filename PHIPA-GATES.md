# HealthOS — PHIPA Gates

Phase 1 builds the TECHNICAL controls. Four gates are PROCESS gates:
they need a human, a document, and a facility's agreement — no code
can close them. They are recorded here so nobody mistakes the Phase 1
build for pilot-readiness. **None of these is done. No real patient or
resident data enters HealthOS until all four are closed.**

## Technical controls — built in Phase 1 (verify, don't trust)

| Control | Where | Status |
|---|---|---|
| Canadian encrypted storage | Supabase Postgres, ca-central-1 (hosted wiring: HOSTED-DB-WIRING.md); local dev Postgres 16 on this machine | Built locally; hosted project created Dec 6, migrated + seeded Dec 7 (Phase 1 seed; Phase 2 seed pending — HOSTED-SEED-RUNBOOK.md); storage bucket still to be created |
| Role-based access | Capability matrix (`src/lib/permissions.ts`), server-enforced on every route + mutation; facility scoping (`src/lib/access.ts`); tenant RLS (`supabase/rls.sql`) | Built + tested |
| Audit logs | Hash-chained append-only `audit_events`, audit-of-audit, MFA-gated export | Built + tested |
| Session timeouts | 12-hour server sessions, MFA step-up on sensitive routes | Built + tested |

## Process gates — NOT done

### G1. Privacy Impact Assessment (PIA)
A PIA for the HealthOS pilot must be completed and filed before any
real personal health information is processed. Owner: the pilot
facility's privacy officer, with the HealthOS operator. Phase 1 does
not write, file, or claim a PIA.

### G2. Breach-response process
A written breach-response process (detect → contain → notify the
privacy officer → assess → notify affected individuals / the IPC where
required → remediate) must exist and the on-call path must be named
before the pilot. Phase 1 does not write it.

### G3. PHIPA agreement with the facility
A signed agreement covering HealthOS as a service provider / agent
handling personal health information on the facility's behalf —
including the purposes, the safeguards, and the return/destruction of
information at the end of the pilot — must be in place. Phase 1 does
not draft or claim one.

### G4. Facility approval to pilot
The pilot facility's leadership (and, where applicable, its privacy
committee) must approve the pilot in writing, including which staff,
which residents/patients, and which data are in scope. Phase 1 does
not seek or claim approval.

## Standing PHIPA discipline (applies from Phase 1 onward)

- **Synthetic demo data only** — the Maple Grove demo tenant is fictional. No real PHI in the repo, the seed, screenshots, or the demo deployment.
- **HealthOS is never the authoritative clinical record** — patient/resident rows are references, not the chart. Existing source systems remain authoritative.
- **Nothing is auto-filed** — AI-extracted information stays "Extracted" until a person confirms it (Phase 2+).
- **AI never diagnoses, prescribes, makes treatment decisions, performs clinical triage, or changes authoritative clinical records.**
- **No browser-localStorage persistence for any health data** — fail closed.
- **Notifications never carry health details** — a pointer to the record only.
- **Speech-recognition disclosure before first use** on every voice surface (Chrome sends audio to Google) — applies when voice surfaces land.
- **Supabase Auth gap (recorded, not hidden):** Supabase MFA has no native backup codes. In Supabase mode, MFA recovery is an admin unenrol + re-enrol. Do not claim backup codes exist in Supabase mode.
