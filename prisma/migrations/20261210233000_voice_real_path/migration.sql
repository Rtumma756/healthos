-- Real-voice round (Dec 10, 2026) — VOICE-ARCHITECTURE §4.
-- Adds the two tables deferred in Phase 5 (voice_agent_permissions,
-- voice_call_participants) plus voice_do_not_call (the internal
-- do-not-call list for §7.5 opt-out handling). Additive only: no
-- existing table is altered, no data is touched. Every new row
-- carries organizationId + facilityId; RLS policies are in
-- supabase/rls.sql (same tenant-isolation pattern as the other
-- voice tables; the server layer remains primary enforcement).
-- CreateTable
CREATE TABLE "voice_agent_permissions" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "voiceAgentId" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "allowed" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "voice_agent_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_call_participants" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "voiceCallId" UUID NOT NULL,
    "participantType" TEXT NOT NULL,
    "displayName" TEXT,
    "userId" UUID,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMP(3),

    CONSTRAINT "voice_call_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_do_not_call" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID,
    "e164Number" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'opt_out',
    "reason" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "voice_do_not_call_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "voice_agent_permissions_voiceAgentId_role_capability_key" ON "voice_agent_permissions"("voiceAgentId", "role", "capability");

-- CreateIndex
CREATE INDEX "voice_agent_permissions_organizationId_idx" ON "voice_agent_permissions"("organizationId");

-- CreateIndex
CREATE INDEX "voice_agent_permissions_voiceAgentId_idx" ON "voice_agent_permissions"("voiceAgentId");

-- CreateIndex
CREATE INDEX "voice_call_participants_organizationId_idx" ON "voice_call_participants"("organizationId");

-- CreateIndex
CREATE INDEX "voice_call_participants_voiceCallId_idx" ON "voice_call_participants"("voiceCallId");

-- CreateIndex
CREATE UNIQUE INDEX "voice_do_not_call_organizationId_e164Number_key" ON "voice_do_not_call"("organizationId", "e164Number");

-- CreateIndex
CREATE INDEX "voice_do_not_call_organizationId_idx" ON "voice_do_not_call"("organizationId");

-- CreateIndex
CREATE INDEX "voice_do_not_call_e164Number_idx" ON "voice_do_not_call"("e164Number");

-- AddForeignKey
ALTER TABLE "voice_agent_permissions" ADD CONSTRAINT "voice_agent_permissions_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_agent_permissions" ADD CONSTRAINT "voice_agent_permissions_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_agent_permissions" ADD CONSTRAINT "voice_agent_permissions_voiceAgentId_fkey" FOREIGN KEY ("voiceAgentId") REFERENCES "voice_agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_call_participants" ADD CONSTRAINT "voice_call_participants_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_call_participants" ADD CONSTRAINT "voice_call_participants_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_call_participants" ADD CONSTRAINT "voice_call_participants_voiceCallId_fkey" FOREIGN KEY ("voiceCallId") REFERENCES "voice_calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_call_participants" ADD CONSTRAINT "voice_call_participants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_do_not_call" ADD CONSTRAINT "voice_do_not_call_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_do_not_call" ADD CONSTRAINT "voice_do_not_call_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE SET NULL ON UPDATE CASCADE;
