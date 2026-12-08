-- Phase 5 Track A — sync ledger + authorized-outbound queue.
-- No HTTP call leaves the app; both tables back the simulator sync.
-- CreateTable
CREATE TABLE "integration_sync_records" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "syncJobId" UUID NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" UUID,
    "externalId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "errorDetail" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_sync_records_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "integration_outbound_updates" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" UUID NOT NULL,
    "payloadSummary" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending-approval',
    "requestedById" UUID,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "acknowledgedAt" TIMESTAMP(3),
    "simulatorAckId" TEXT,
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integration_outbound_updates_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "integration_sync_records_syncJobId_outcome_idx" ON "integration_sync_records"("syncJobId", "outcome");
-- CreateIndex
CREATE INDEX "integration_sync_records_connectionId_entityType_externalId_idx" ON "integration_sync_records"("connectionId", "entityType", "externalId");
-- CreateIndex
CREATE UNIQUE INDEX "integration_sync_records_connectionId_entityType_externalId_key" ON "integration_sync_records"("connectionId", "entityType", "externalId", "syncJobId");
-- CreateIndex
CREATE INDEX "integration_outbound_updates_organizationId_idx" ON "integration_outbound_updates"("organizationId");
-- CreateIndex
CREATE INDEX "integration_outbound_updates_connectionId_idx" ON "integration_outbound_updates"("connectionId");
-- CreateIndex
CREATE INDEX "integration_outbound_updates_status_idx" ON "integration_outbound_updates"("status");
-- AddForeignKey
ALTER TABLE "integration_sync_records" ADD CONSTRAINT "integration_sync_records_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "integration_sync_records" ADD CONSTRAINT "integration_sync_records_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "integration_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "integration_sync_records" ADD CONSTRAINT "integration_sync_records_syncJobId_fkey" FOREIGN KEY ("syncJobId") REFERENCES "integration_sync_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "integration_outbound_updates" ADD CONSTRAINT "integration_outbound_updates_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "integration_outbound_updates" ADD CONSTRAINT "integration_outbound_updates_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "integration_outbound_updates" ADD CONSTRAINT "integration_outbound_updates_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "integration_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "integration_outbound_updates" ADD CONSTRAINT "integration_outbound_updates_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "integration_outbound_updates" ADD CONSTRAINT "integration_outbound_updates_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
