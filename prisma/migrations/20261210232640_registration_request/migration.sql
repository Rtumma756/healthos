-- Self-registration (Dec 10, 2026): store the facility/organisation an
-- applicant asked to join, so the approving admin can see it.
-- Additive only: one nullable column, no data change, no backfill.
ALTER TABLE "users" ADD COLUMN "registrationRequest" TEXT;
