-- CreateTable
CREATE TABLE "clinic_patient_references" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID,
    "displayName" TEXT NOT NULL,
    "ageYears" INTEGER,
    "externalId" TEXT,
    "provenance" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clinic_patient_references_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinic_referrals" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "referenceNo" TEXT NOT NULL,
    "patientReferenceId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "workflowInstanceId" UUID,
    "referredTo" TEXT NOT NULL,
    "referringPhysician" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "urgency" TEXT NOT NULL DEFAULT 'routine',
    "referralDate" TIMESTAMP(3) NOT NULL,
    "targetDate" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "stageEnteredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "completedById" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clinic_referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinic_appointment_references" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "referralId" UUID NOT NULL,
    "specialistName" TEXT NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "location" TEXT,
    "status" TEXT NOT NULL DEFAULT 'booked',
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clinic_appointment_references_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_follow_ups" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "referralId" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "recordedById" UUID,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referral_follow_ups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "clinic_patient_references_organizationId_idx" ON "clinic_patient_references"("organizationId");

-- CreateIndex
CREATE INDEX "clinic_patient_references_facilityId_idx" ON "clinic_patient_references"("facilityId");

-- CreateIndex
CREATE UNIQUE INDEX "clinic_referrals_documentId_key" ON "clinic_referrals"("documentId");

-- CreateIndex
CREATE INDEX "clinic_referrals_organizationId_idx" ON "clinic_referrals"("organizationId");

-- CreateIndex
CREATE INDEX "clinic_referrals_facilityId_idx" ON "clinic_referrals"("facilityId");

-- CreateIndex
CREATE INDEX "clinic_referrals_status_idx" ON "clinic_referrals"("status");

-- CreateIndex
CREATE INDEX "clinic_referrals_referralDate_idx" ON "clinic_referrals"("referralDate");

-- CreateIndex
CREATE UNIQUE INDEX "clinic_referrals_organizationId_referenceNo_key" ON "clinic_referrals"("organizationId", "referenceNo");

-- CreateIndex
CREATE INDEX "clinic_appointment_references_organizationId_idx" ON "clinic_appointment_references"("organizationId");

-- CreateIndex
CREATE INDEX "clinic_appointment_references_referralId_idx" ON "clinic_appointment_references"("referralId");

-- CreateIndex
CREATE INDEX "referral_follow_ups_organizationId_idx" ON "referral_follow_ups"("organizationId");

-- CreateIndex
CREATE INDEX "referral_follow_ups_referralId_at_idx" ON "referral_follow_ups"("referralId", "at");

-- AddForeignKey
ALTER TABLE "clinic_patient_references" ADD CONSTRAINT "clinic_patient_references_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_patient_references" ADD CONSTRAINT "clinic_patient_references_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_patientReferenceId_fkey" FOREIGN KEY ("patientReferenceId") REFERENCES "clinic_patient_references"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_workflowInstanceId_fkey" FOREIGN KEY ("workflowInstanceId") REFERENCES "workflow_instances"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_completedById_fkey" FOREIGN KEY ("completedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_appointment_references" ADD CONSTRAINT "clinic_appointment_references_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_appointment_references" ADD CONSTRAINT "clinic_appointment_references_referralId_fkey" FOREIGN KEY ("referralId") REFERENCES "clinic_referrals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_appointment_references" ADD CONSTRAINT "clinic_appointment_references_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_follow_ups" ADD CONSTRAINT "referral_follow_ups_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_follow_ups" ADD CONSTRAINT "referral_follow_ups_referralId_fkey" FOREIGN KEY ("referralId") REFERENCES "clinic_referrals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_follow_ups" ADD CONSTRAINT "referral_follow_ups_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Phase 3: RLS on the four clinic tables (same tenant-isolation
-- pattern as the existing 22 tables; server layer is primary
-- enforcement, see supabase/rls.sql).
ALTER TABLE clinic_patient_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinic_referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinic_appointment_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE referral_follow_ups ENABLE ROW LEVEL SECURITY;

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
