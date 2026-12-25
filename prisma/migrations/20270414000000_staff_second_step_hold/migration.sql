-- Set when a password reset removes the only second step of a login that requires one.
-- Cleared by a system administrator's two-step reset.
ALTER TABLE "AuthCredential" ADD COLUMN "secondStepHeldAt" TIMESTAMP(3);

-- A parent sign-up kept under a legal hold on a person who has since been anonymized.
ALTER TABLE "ClubParentSubmission" ADD COLUMN "keptForPersonId" TEXT;
