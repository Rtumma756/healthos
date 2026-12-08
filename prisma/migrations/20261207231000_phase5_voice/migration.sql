-- Phase 5 Track B — HealthOS Voice tables (VOICE-ARCHITECTURE §4).
-- All rows simulated in this phase; voice_recordings holds a simulated:// reference only, never bytes.
-- voice_agent_permissions + voice_call_participants are DEFERRED (spec §3) — not built.
-- CreateTable
CREATE TABLE "voice_agents" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "providerId" TEXT NOT NULL DEFAULT 'simulated',
    "providerAgentRef" TEXT,
    "language" TEXT NOT NULL DEFAULT 'en',
    "promptVersion" TEXT NOT NULL DEFAULT '1',
    "disclosureScriptVersion" TEXT NOT NULL DEFAULT '1',
    "guardrails" JSONB,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "voice_agents_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "voice_phone_numbers" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "providerId" TEXT NOT NULL DEFAULT 'simulated',
    "e164Number" TEXT NOT NULL,
    "numberType" TEXT NOT NULL DEFAULT 'local',
    "purpose" TEXT,
    "voiceAgentId" UUID,
    "status" TEXT NOT NULL DEFAULT 'active',
    "purchasedAt" TIMESTAMP(3),

    CONSTRAINT "voice_phone_numbers_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "voice_calls" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "providerId" TEXT NOT NULL DEFAULT 'simulated',
    "providerCallId" TEXT NOT NULL,
    "voiceAgentId" UUID,
    "phoneNumberId" UUID,
    "direction" TEXT NOT NULL,
    "callerNumber" TEXT,
    "calleeNumber" TEXT,
    "callerName" TEXT,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "durationSeconds" INTEGER,
    "disposition" TEXT,
    "transcriptionStatus" TEXT NOT NULL DEFAULT 'pending',
    "idempotencyKey" TEXT NOT NULL,
    "simulated" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "voice_calls_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "voice_transcripts" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "voiceCallId" UUID NOT NULL,
    "turnIndex" INTEGER NOT NULL,
    "speaker" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "confidence" DOUBLE PRECISION,
    "startedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "providerTurnId" TEXT,

    CONSTRAINT "voice_transcripts_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "voice_recordings" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "voiceCallId" UUID NOT NULL,
    "storageReference" TEXT NOT NULL,
    "providerRecordingId" TEXT,
    "durationSeconds" INTEGER,
    "mimeType" TEXT,
    "retentionUntil" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "deleteReason" TEXT,

    CONSTRAINT "voice_recordings_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "voice_consents" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "voiceCallId" UUID NOT NULL,
    "consentType" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "method" TEXT,
    "disclosureVersion" TEXT NOT NULL,
    "evidence" TEXT,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedBy" TEXT,

    CONSTRAINT "voice_consents_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "voice_extracted_data" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "voiceCallId" UUID NOT NULL,
    "fieldName" TEXT NOT NULL,
    "fieldValue" JSONB NOT NULL,
    "confidence" DOUBLE PRECISION,
    "sourceTurnRef" TEXT,
    "extractionVersion" TEXT NOT NULL DEFAULT '1',
    "modelUsed" TEXT NOT NULL DEFAULT 'healthos-voice-rules-1',
    "status" TEXT NOT NULL DEFAULT 'extracted',

    CONSTRAINT "voice_extracted_data_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "voice_call_outcomes" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "voiceCallId" UUID NOT NULL,
    "intent" TEXT,
    "disposition" TEXT,
    "summary" JSONB,
    "reviewedById" UUID,
    "reviewDecision" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewReason" TEXT,
    "nextAction" TEXT,
    "nextActionOwnerId" UUID,

    CONSTRAINT "voice_call_outcomes_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "voice_provider_events" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "providerId" TEXT NOT NULL DEFAULT 'simulated',
    "providerEventId" TEXT NOT NULL,
    "voiceCallId" UUID,
    "eventType" TEXT NOT NULL,
    "rawPayload" JSONB,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "processingStatus" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,

    CONSTRAINT "voice_provider_events_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "voice_action_links" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "voiceCallId" UUID NOT NULL,
    "actionType" TEXT NOT NULL,
    "targetType" TEXT,
    "targetId" UUID,
    "idempotencyKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voice_action_links_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "voice_agents_organizationId_idx" ON "voice_agents"("organizationId");
-- CreateIndex
CREATE INDEX "voice_agents_facilityId_idx" ON "voice_agents"("facilityId");
-- CreateIndex
CREATE INDEX "voice_phone_numbers_organizationId_idx" ON "voice_phone_numbers"("organizationId");
-- CreateIndex
CREATE UNIQUE INDEX "voice_phone_numbers_organizationId_e164Number_key" ON "voice_phone_numbers"("organizationId", "e164Number");
-- CreateIndex
CREATE UNIQUE INDEX "voice_calls_providerCallId_key" ON "voice_calls"("providerCallId");
-- CreateIndex
CREATE UNIQUE INDEX "voice_calls_idempotencyKey_key" ON "voice_calls"("idempotencyKey");
-- CreateIndex
CREATE INDEX "voice_calls_organizationId_idx" ON "voice_calls"("organizationId");
-- CreateIndex
CREATE INDEX "voice_calls_facilityId_startedAt_idx" ON "voice_calls"("facilityId", "startedAt");
-- CreateIndex
CREATE INDEX "voice_calls_providerCallId_idx" ON "voice_calls"("providerCallId");
-- CreateIndex
CREATE INDEX "voice_transcripts_voiceCallId_turnIndex_idx" ON "voice_transcripts"("voiceCallId", "turnIndex");
-- CreateIndex
CREATE UNIQUE INDEX "voice_transcripts_voiceCallId_turnIndex_key" ON "voice_transcripts"("voiceCallId", "turnIndex");
-- CreateIndex
CREATE INDEX "voice_recordings_voiceCallId_idx" ON "voice_recordings"("voiceCallId");
-- CreateIndex
CREATE INDEX "voice_consents_voiceCallId_idx" ON "voice_consents"("voiceCallId");
-- CreateIndex
CREATE UNIQUE INDEX "voice_consents_voiceCallId_consentType_key" ON "voice_consents"("voiceCallId", "consentType");
-- CreateIndex
CREATE INDEX "voice_extracted_data_voiceCallId_idx" ON "voice_extracted_data"("voiceCallId");
-- CreateIndex
CREATE UNIQUE INDEX "voice_extracted_data_voiceCallId_fieldName_extractionVersio_key" ON "voice_extracted_data"("voiceCallId", "fieldName", "extractionVersion");
-- CreateIndex
CREATE UNIQUE INDEX "voice_call_outcomes_voiceCallId_key" ON "voice_call_outcomes"("voiceCallId");
-- CreateIndex
CREATE INDEX "voice_call_outcomes_organizationId_idx" ON "voice_call_outcomes"("organizationId");
-- CreateIndex
CREATE INDEX "voice_provider_events_voiceCallId_idx" ON "voice_provider_events"("voiceCallId");
-- CreateIndex
CREATE UNIQUE INDEX "voice_provider_events_providerId_providerEventId_key" ON "voice_provider_events"("providerId", "providerEventId");
-- CreateIndex
CREATE UNIQUE INDEX "voice_action_links_idempotencyKey_key" ON "voice_action_links"("idempotencyKey");
-- CreateIndex
CREATE INDEX "voice_action_links_voiceCallId_idx" ON "voice_action_links"("voiceCallId");
-- AddForeignKey
ALTER TABLE "voice_agents" ADD CONSTRAINT "voice_agents_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_agents" ADD CONSTRAINT "voice_agents_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_phone_numbers" ADD CONSTRAINT "voice_phone_numbers_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_phone_numbers" ADD CONSTRAINT "voice_phone_numbers_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_phone_numbers" ADD CONSTRAINT "voice_phone_numbers_voiceAgentId_fkey" FOREIGN KEY ("voiceAgentId") REFERENCES "voice_agents"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_voiceAgentId_fkey" FOREIGN KEY ("voiceAgentId") REFERENCES "voice_agents"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_phoneNumberId_fkey" FOREIGN KEY ("phoneNumberId") REFERENCES "voice_phone_numbers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_transcripts" ADD CONSTRAINT "voice_transcripts_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_transcripts" ADD CONSTRAINT "voice_transcripts_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_transcripts" ADD CONSTRAINT "voice_transcripts_voiceCallId_fkey" FOREIGN KEY ("voiceCallId") REFERENCES "voice_calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_recordings" ADD CONSTRAINT "voice_recordings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_recordings" ADD CONSTRAINT "voice_recordings_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_recordings" ADD CONSTRAINT "voice_recordings_voiceCallId_fkey" FOREIGN KEY ("voiceCallId") REFERENCES "voice_calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_consents" ADD CONSTRAINT "voice_consents_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_consents" ADD CONSTRAINT "voice_consents_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_consents" ADD CONSTRAINT "voice_consents_voiceCallId_fkey" FOREIGN KEY ("voiceCallId") REFERENCES "voice_calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_extracted_data" ADD CONSTRAINT "voice_extracted_data_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_extracted_data" ADD CONSTRAINT "voice_extracted_data_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_extracted_data" ADD CONSTRAINT "voice_extracted_data_voiceCallId_fkey" FOREIGN KEY ("voiceCallId") REFERENCES "voice_calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_call_outcomes" ADD CONSTRAINT "voice_call_outcomes_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_call_outcomes" ADD CONSTRAINT "voice_call_outcomes_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_call_outcomes" ADD CONSTRAINT "voice_call_outcomes_voiceCallId_fkey" FOREIGN KEY ("voiceCallId") REFERENCES "voice_calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_call_outcomes" ADD CONSTRAINT "voice_call_outcomes_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_call_outcomes" ADD CONSTRAINT "voice_call_outcomes_nextActionOwnerId_fkey" FOREIGN KEY ("nextActionOwnerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_provider_events" ADD CONSTRAINT "voice_provider_events_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_provider_events" ADD CONSTRAINT "voice_provider_events_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_provider_events" ADD CONSTRAINT "voice_provider_events_voiceCallId_fkey" FOREIGN KEY ("voiceCallId") REFERENCES "voice_calls"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_action_links" ADD CONSTRAINT "voice_action_links_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_action_links" ADD CONSTRAINT "voice_action_links_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "voice_action_links" ADD CONSTRAINT "voice_action_links_voiceCallId_fkey" FOREIGN KEY ("voiceCallId") REFERENCES "voice_calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;
