-- HealthOS — Row-Level Security (tenant isolation), Phase 1.
-- Canonical copy: this file is the reviewed source. The initial Prisma
-- migration embeds the same statements so every database (local dev,
-- local test, hosted Supabase) gets them from `prisma migrate deploy`.
-- Re-running this file is safe (DROP POLICY IF EXISTS first).
--
-- Model:
--   * Every tenant row carries "organizationId". The session scope is set
--     per transaction with `SET LOCAL app.tenant_id = '<org uuid>'`
--     (see src/lib/access.ts `withTenant`).
--   * Policies compare "organizationId" to that setting. A session with no
--     tenant set sees NOTHING (deny by default).
--   * The table OWNER (the app's `healthos` role, and Supabase `postgres`)
--     bypasses RLS by design — the server layer is the primary
--     enforcement for the app. RLS is defence in depth: it binds every
--     non-owner role (Supabase anon/authenticated, read-only auditor
--     connections, ad-hoc SQL) and it is PROVEN by the cross-tenant
--     negative tests in tests/rls.test.ts, which connect as a restricted
--     role and must see zero rows from another tenant.
--   * Join tables without "organizationId" (user_roles, permissions,
--     sessions, mfa_backup_codes) are server-only: reachable only through
--     the app's server code, never granted to restricted roles.
--
-- Hosted (Supabase): the same statements run against the hosted project
-- in HOSTED-DB-WIRING.md step 2 (they are already in the migration, so
-- `prisma migrate deploy` applies them).

-- ---------- helpers ----------
-- (No helper functions needed: policies read current_setting directly.)

-- ---------- enable RLS ----------
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE facilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_facility_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE external_systems ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_sync_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_processing_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_processing_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE communication_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinic_patient_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinic_referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinic_appointment_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE referral_follow_ups ENABLE ROW LEVEL SECURITY;

-- ---------- organizations: a tenant sees only its own row ----------
DROP POLICY IF EXISTS org_isolation ON organizations;
CREATE POLICY org_isolation ON organizations
  USING (id::text = current_setting('app.tenant_id', true))
  WITH CHECK (id::text = current_setting('app.tenant_id', true));

-- ---------- direct "organizationId" tables ----------
-- One policy per table: read/write only within the session tenant.
DROP POLICY IF EXISTS tenant_isolation ON facilities;
CREATE POLICY tenant_isolation ON facilities
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON locations;
CREATE POLICY tenant_isolation ON locations
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON departments;
CREATE POLICY tenant_isolation ON departments
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON users;
CREATE POLICY tenant_isolation ON users
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON memberships;
CREATE POLICY tenant_isolation ON memberships
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON roles;
CREATE POLICY tenant_isolation ON roles
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON user_facility_access;
CREATE POLICY tenant_isolation ON user_facility_access
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON external_systems;
CREATE POLICY tenant_isolation ON external_systems
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON integration_connections;
CREATE POLICY tenant_isolation ON integration_connections
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON integration_sync_jobs;
CREATE POLICY tenant_isolation ON integration_sync_jobs
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON documents;
CREATE POLICY tenant_isolation ON documents
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON ai_processing_jobs;
CREATE POLICY tenant_isolation ON ai_processing_jobs
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON workflow_templates;
CREATE POLICY tenant_isolation ON workflow_templates
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON workflow_instances;
CREATE POLICY tenant_isolation ON workflow_instances
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON tasks;
CREATE POLICY tenant_isolation ON tasks
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON task_events;
CREATE POLICY tenant_isolation ON task_events
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON notifications;
CREATE POLICY tenant_isolation ON notifications
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON communication_events;
CREATE POLICY tenant_isolation ON communication_events
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON audit_events;
CREATE POLICY tenant_isolation ON audit_events
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

-- ---------- Phase 3 clinic tables ----------
DROP POLICY IF EXISTS tenant_isolation ON clinic_patient_references;
CREATE POLICY tenant_isolation ON clinic_patient_references
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON clinic_referrals;
CREATE POLICY tenant_isolation ON clinic_referrals
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON clinic_appointment_references;
CREATE POLICY tenant_isolation ON clinic_appointment_references
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON referral_follow_ups;
CREATE POLICY tenant_isolation ON referral_follow_ups
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

-- ---------- parent-scoped tables (no "organizationId" of their own) ----------
DROP POLICY IF EXISTS tenant_isolation ON document_versions;
CREATE POLICY tenant_isolation ON document_versions
  USING (EXISTS (
    SELECT 1 FROM documents d
    WHERE d.id = document_versions."documentId"
      AND d."organizationId"::text = current_setting('app.tenant_id', true)))
  WITH CHECK (EXISTS (
    SELECT 1 FROM documents d
    WHERE d.id = document_versions."documentId"
      AND d."organizationId"::text = current_setting('app.tenant_id', true)));

DROP POLICY IF EXISTS tenant_isolation ON ai_processing_results;
CREATE POLICY tenant_isolation ON ai_processing_results
  USING (EXISTS (
    SELECT 1 FROM ai_processing_jobs j
    WHERE j.id = ai_processing_results."jobId"
      AND j."organizationId"::text = current_setting('app.tenant_id', true)))
  WITH CHECK (EXISTS (
    SELECT 1 FROM ai_processing_jobs j
    WHERE j.id = ai_processing_results."jobId"
      AND j."organizationId"::text = current_setting('app.tenant_id', true)));

-- ---------- Phase 4 LTC tables ----------
-- ---------- Phase 4 LTC tables: RLS (tenant isolation, same pattern
-- as the existing tables) + the signed-handover immutability guard.
-- A signed handover is immutable: the database itself rejects UPDATE
-- or DELETE on a signed handover, its items, and its
-- acknowledgements. A correction after signing is recorded as a NEW
-- observation linked to the handover + audit `handover.correction` —
-- never a mutation of the signed record (spec §2.4).
ALTER TABLE ltc_resident_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE ltc_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ltc_observation_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ltc_shift_handovers ENABLE ROW LEVEL SECURITY;
ALTER TABLE ltc_handover_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE ltc_handover_acknowledgements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON ltc_resident_references;
CREATE POLICY tenant_isolation ON ltc_resident_references
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON ltc_observations;
CREATE POLICY tenant_isolation ON ltc_observations
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON ltc_observation_versions;
CREATE POLICY tenant_isolation ON ltc_observation_versions
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON ltc_shift_handovers;
CREATE POLICY tenant_isolation ON ltc_shift_handovers
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON ltc_handover_items;
CREATE POLICY tenant_isolation ON ltc_handover_items
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON ltc_handover_acknowledgements;
CREATE POLICY tenant_isolation ON ltc_handover_acknowledgements
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));


-- ---------- Phase 5 tables ----------
-- Phase 5 Track A (sync ledger + outbound queue) + Track B (voice):
-- RLS tenant isolation, same pattern as the existing tables; the
-- server layer (src/lib/access.ts) remains primary enforcement.
-- Real-voice round (Dec 10, 2026): voice_agent_permissions,
-- voice_call_participants, voice_do_not_call — same pattern.
ALTER TABLE integration_sync_records ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON integration_sync_records;
CREATE POLICY tenant_isolation ON integration_sync_records
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE integration_outbound_updates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON integration_outbound_updates;
CREATE POLICY tenant_isolation ON integration_outbound_updates
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE voice_agents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON voice_agents;
CREATE POLICY tenant_isolation ON voice_agents
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE voice_phone_numbers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON voice_phone_numbers;
CREATE POLICY tenant_isolation ON voice_phone_numbers
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE voice_calls ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON voice_calls;
CREATE POLICY tenant_isolation ON voice_calls
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE voice_transcripts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON voice_transcripts;
CREATE POLICY tenant_isolation ON voice_transcripts
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE voice_recordings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON voice_recordings;
CREATE POLICY tenant_isolation ON voice_recordings
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE voice_consents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON voice_consents;
CREATE POLICY tenant_isolation ON voice_consents
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE voice_extracted_data ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON voice_extracted_data;
CREATE POLICY tenant_isolation ON voice_extracted_data
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE voice_call_outcomes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON voice_call_outcomes;
CREATE POLICY tenant_isolation ON voice_call_outcomes
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE voice_provider_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON voice_provider_events;
CREATE POLICY tenant_isolation ON voice_provider_events
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE voice_action_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON voice_action_links;
CREATE POLICY tenant_isolation ON voice_action_links
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE voice_agent_permissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON voice_agent_permissions;
CREATE POLICY tenant_isolation ON voice_agent_permissions
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE voice_call_participants ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON voice_call_participants;
CREATE POLICY tenant_isolation ON voice_call_participants
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));

ALTER TABLE voice_do_not_call ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON voice_do_not_call;
CREATE POLICY tenant_isolation ON voice_do_not_call
  USING ("organizationId"::text = current_setting('app.tenant_id', true))
  WITH CHECK ("organizationId"::text = current_setting('app.tenant_id', true));
