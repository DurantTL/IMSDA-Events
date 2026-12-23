-- Outside training on a club staff training record (#493). Additive: two nullable columns.
ALTER TABLE "ClubStaffTrainingRecord" ADD COLUMN "provider" TEXT;
ALTER TABLE "ClubStaffTrainingRecord" ADD COLUMN "expiresOn" DATE;
