-- An instructor can be listed without an email (no invite or sign-in until one is added).
ALTER TABLE "HonorInstructor" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "HonorInstructor" ADD COLUMN "emailFromRoster" BOOLEAN NOT NULL DEFAULT false;
