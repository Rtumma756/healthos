-- CreateTable
CREATE TABLE "ltc_resident_references" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "displayName" TEXT NOT NULL,
    "roomLabel" TEXT,
    "locationId" UUID,
    "ageYears" INTEGER,
    "externalId" TEXT,
    "provenance" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ltc_resident_references_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ltc_observations" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "residentReferenceId" UUID NOT NULL,
    "workflowInstanceId" UUID,
    "topics" TEXT[],
    "flags" TEXT[],
    "attentionLevel" TEXT NOT NULL DEFAULT 'none',
    "escalated" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT NOT NULL,
    "recordedById" UUID,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "shiftLabel" TEXT,
    "status" TEXT NOT NULL DEFAULT 'recorded',
    "reviewedById" UUID,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "closedAt" TIMESTAMP(3),
    "closedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ltc_observations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ltc_observation_versions" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "observationId" UUID NOT NULL,
    "versionNo" INTEGER NOT NULL,
    "topics" TEXT[],
    "flags" TEXT[],
    "note" TEXT NOT NULL,
    "editedById" UUID,
    "editedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "editReason" TEXT,

    CONSTRAINT "ltc_observation_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ltc_shift_handovers" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "shiftDate" TIMESTAMP(3) NOT NULL,
    "outgoingShift" TEXT NOT NULL,
    "incomingShift" TEXT NOT NULL,
    "boundaryAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "compiledById" UUID,
    "compiledAt" TIMESTAMP(3),
    "outgoingSignedById" UUID,
    "outgoingSignedAt" TIMESTAMP(3),
    "incomingSignedById" UUID,
    "incomingSignedAt" TIMESTAMP(3),
    "supervisorNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ltc_shift_handovers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ltc_handover_items" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "handoverId" UUID NOT NULL,
    "itemKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "linkedObservationIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "linkedTaskIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ltc_handover_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ltc_handover_acknowledgements" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "handoverId" UUID NOT NULL,
    "itemKey" TEXT NOT NULL,
    "acknowledgedById" UUID,
    "acknowledgedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ltc_handover_acknowledgements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ltc_resident_references_organizationId_idx" ON "ltc_resident_references"("organizationId");

-- CreateIndex
CREATE INDEX "ltc_resident_references_facilityId_idx" ON "ltc_resident_references"("facilityId");

-- CreateIndex
CREATE INDEX "ltc_observations_organizationId_idx" ON "ltc_observations"("organizationId");

-- CreateIndex
CREATE INDEX "ltc_observations_facilityId_idx" ON "ltc_observations"("facilityId");

-- CreateIndex
CREATE INDEX "ltc_observations_residentReferenceId_idx" ON "ltc_observations"("residentReferenceId");

-- CreateIndex
CREATE INDEX "ltc_observations_recordedAt_idx" ON "ltc_observations"("recordedAt");

-- CreateIndex
CREATE INDEX "ltc_observations_status_idx" ON "ltc_observations"("status");

-- CreateIndex
CREATE INDEX "ltc_observation_versions_organizationId_idx" ON "ltc_observation_versions"("organizationId");

-- CreateIndex
CREATE INDEX "ltc_observation_versions_observationId_versionNo_idx" ON "ltc_observation_versions"("observationId", "versionNo");

-- CreateIndex
CREATE UNIQUE INDEX "ltc_observation_versions_observationId_versionNo_key" ON "ltc_observation_versions"("observationId", "versionNo");

-- CreateIndex
CREATE INDEX "ltc_shift_handovers_organizationId_idx" ON "ltc_shift_handovers"("organizationId");

-- CreateIndex
CREATE INDEX "ltc_shift_handovers_facilityId_boundaryAt_idx" ON "ltc_shift_handovers"("facilityId", "boundaryAt");

-- CreateIndex
CREATE UNIQUE INDEX "ltc_shift_handovers_organizationId_facilityId_shiftDate_out_key" ON "ltc_shift_handovers"("organizationId", "facilityId", "shiftDate", "outgoingShift");

-- CreateIndex
CREATE INDEX "ltc_handover_items_organizationId_idx" ON "ltc_handover_items"("organizationId");

-- CreateIndex
CREATE INDEX "ltc_handover_items_handoverId_idx" ON "ltc_handover_items"("handoverId");

-- CreateIndex
CREATE UNIQUE INDEX "ltc_handover_items_handoverId_itemKey_key" ON "ltc_handover_items"("handoverId", "itemKey");

-- CreateIndex
CREATE INDEX "ltc_handover_acknowledgements_organizationId_idx" ON "ltc_handover_acknowledgements"("organizationId");

-- CreateIndex
CREATE INDEX "ltc_handover_acknowledgements_handoverId_itemKey_idx" ON "ltc_handover_acknowledgements"("handoverId", "itemKey");

-- CreateIndex
CREATE UNIQUE INDEX "ltc_handover_acknowledgements_handoverId_itemKey_key" ON "ltc_handover_acknowledgements"("handoverId", "itemKey");

-- AddForeignKey
ALTER TABLE "ltc_resident_references" ADD CONSTRAINT "ltc_resident_references_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_resident_references" ADD CONSTRAINT "ltc_resident_references_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_resident_references" ADD CONSTRAINT "ltc_resident_references_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "locations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_observations" ADD CONSTRAINT "ltc_observations_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_observations" ADD CONSTRAINT "ltc_observations_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_observations" ADD CONSTRAINT "ltc_observations_residentReferenceId_fkey" FOREIGN KEY ("residentReferenceId") REFERENCES "ltc_resident_references"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_observations" ADD CONSTRAINT "ltc_observations_workflowInstanceId_fkey" FOREIGN KEY ("workflowInstanceId") REFERENCES "workflow_instances"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_observations" ADD CONSTRAINT "ltc_observations_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_observations" ADD CONSTRAINT "ltc_observations_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_observations" ADD CONSTRAINT "ltc_observations_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_observation_versions" ADD CONSTRAINT "ltc_observation_versions_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_observation_versions" ADD CONSTRAINT "ltc_observation_versions_observationId_fkey" FOREIGN KEY ("observationId") REFERENCES "ltc_observations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_observation_versions" ADD CONSTRAINT "ltc_observation_versions_editedById_fkey" FOREIGN KEY ("editedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_shift_handovers" ADD CONSTRAINT "ltc_shift_handovers_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_shift_handovers" ADD CONSTRAINT "ltc_shift_handovers_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_shift_handovers" ADD CONSTRAINT "ltc_shift_handovers_compiledById_fkey" FOREIGN KEY ("compiledById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_shift_handovers" ADD CONSTRAINT "ltc_shift_handovers_outgoingSignedById_fkey" FOREIGN KEY ("outgoingSignedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_shift_handovers" ADD CONSTRAINT "ltc_shift_handovers_incomingSignedById_fkey" FOREIGN KEY ("incomingSignedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_handover_items" ADD CONSTRAINT "ltc_handover_items_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_handover_items" ADD CONSTRAINT "ltc_handover_items_handoverId_fkey" FOREIGN KEY ("handoverId") REFERENCES "ltc_shift_handovers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_handover_acknowledgements" ADD CONSTRAINT "ltc_handover_acknowledgements_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_handover_acknowledgements" ADD CONSTRAINT "ltc_handover_acknowledgements_handoverId_fkey" FOREIGN KEY ("handoverId") REFERENCES "ltc_shift_handovers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ltc_handover_acknowledgements" ADD CONSTRAINT "ltc_handover_acknowledgements_acknowledgedById_fkey" FOREIGN KEY ("acknowledgedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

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

CREATE OR REPLACE FUNCTION healthos_reject_signed_handover_mutation()
RETURNS trigger AS $$
BEGIN
  IF TG_TABLE_NAME = 'ltc_shift_handovers' THEN
    IF OLD.status = 'signed' THEN
      RAISE EXCEPTION 'signed handover %: % is not allowed — record a correction as a new observation instead', TG_TABLE_NAME, TG_OP;
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM ltc_shift_handovers h WHERE h.id = OLD."handoverId" AND h.status = 'signed') THEN
      RAISE EXCEPTION 'signed handover %: % is not allowed — record a correction as a new observation instead', TG_TABLE_NAME, TG_OP;
    END IF;
  END IF;
  -- BEFORE UPDATE must return NEW (the row as updated) — returning
  -- OLD silently turns every UPDATE into a no-op. DELETE returns OLD.
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ltc_shift_handovers_signed_immutable ON ltc_shift_handovers;
CREATE TRIGGER ltc_shift_handovers_signed_immutable
  BEFORE UPDATE OR DELETE ON ltc_shift_handovers
  FOR EACH ROW EXECUTE FUNCTION healthos_reject_signed_handover_mutation();

DROP TRIGGER IF EXISTS ltc_handover_items_signed_immutable ON ltc_handover_items;
CREATE TRIGGER ltc_handover_items_signed_immutable
  BEFORE UPDATE OR DELETE ON ltc_handover_items
  FOR EACH ROW EXECUTE FUNCTION healthos_reject_signed_handover_mutation();

DROP TRIGGER IF EXISTS ltc_handover_acknowledgements_signed_immutable ON ltc_handover_acknowledgements;
CREATE TRIGGER ltc_handover_acknowledgements_signed_immutable
  BEFORE UPDATE OR DELETE ON ltc_handover_acknowledgements
  FOR EACH ROW EXECUTE FUNCTION healthos_reject_signed_handover_mutation();
