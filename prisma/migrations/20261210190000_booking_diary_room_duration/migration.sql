-- Booking diary (Dec 10, 2026): the user reversed the Phase 3
-- record-only decision for appointments. Additive-only: a slot length
-- and a room link on clinic_appointment_references so the diary can
-- check conflicts. No data is rewritten; existing rows keep their
-- free-text `location` and gain the 30-minute default.
ALTER TABLE "clinic_appointment_references" ADD COLUMN "durationMinutes" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "clinic_appointment_references" ADD COLUMN "locationId" UUID;

ALTER TABLE "clinic_appointment_references" ADD CONSTRAINT "clinic_appointment_references_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "locations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "clinic_appointment_references_locationId_idx" ON "clinic_appointment_references"("locationId");
CREATE INDEX "clinic_appointment_references_organizationId_scheduledAt_idx" ON "clinic_appointment_references"("organizationId", "scheduledAt");
