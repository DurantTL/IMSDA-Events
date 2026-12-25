-- Set when a password reset removes the only second step of a login that requires one.
-- Cleared by a system administrator's two-step reset.
ALTER TABLE "AuthCredential" ADD COLUMN "secondStepHeldAt" TIMESTAMP(3);

-- The people under a legal hold a parent sign-up is kept for, recorded when anonymizing replaces a name.
ALTER TABLE "ClubParentSubmission" ADD COLUMN "keptForPersonIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
