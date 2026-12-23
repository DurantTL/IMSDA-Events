-- A system administrator can clear a wrong match between an account and an under-18 roster member. Additive only.
ALTER TABLE "AttendeeAccount"
  ADD COLUMN "youthMatchClearedAt" TIMESTAMP(3),
  ADD COLUMN "youthMatchClearedByUserId" TEXT;
