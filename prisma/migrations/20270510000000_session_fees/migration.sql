-- A fee for a session (#2428). Additive: one enum value and two columns that default to no fee.
ALTER TYPE "RegistrationAdjustmentKind" ADD VALUE 'SESSION_FEE';

ALTER TABLE "EventSession" ADD COLUMN "feeCents" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "EventSession" ADD CONSTRAINT "EventSession_feeCents_check" CHECK ("feeCents" >= 0);

-- The fee as it was when the person signed up.
ALTER TABLE "EventSessionSignup" ADD COLUMN "feeCents" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "EventSessionSignup" ADD CONSTRAINT "EventSessionSignup_feeCents_check" CHECK ("feeCents" >= 0);
