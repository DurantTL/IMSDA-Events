-- Automatic charging of club payment plan parts (#2366). Off unless CLUB_AUTOPAY_ENABLED; nothing existing changes.
-- New enum values are only added here, not used, so they are safe inside the migration's transaction.
ALTER TYPE "MessageTemplateKey" ADD VALUE 'CLUB_AUTOPAY_CONFIRMATION';
ALTER TYPE "MessageTemplateKey" ADD VALUE 'CLUB_AUTOPAY_DECLINED';
ALTER TYPE "MessageTemplateKey" ADD VALUE 'CLUB_AUTOPAY_DIRECTOR';

CREATE TYPE "ClubAutopayStatus" AS ENUM ('PENDING', 'ACTIVE', 'STOPPED', 'FAILED');

ALTER TABLE "ClubPaymentConnection" ADD COLUMN "autopayScopesGrantedAt" TIMESTAMP(3);
ALTER TABLE "ClubPaymentPlan" ADD COLUMN "autopayOffered" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ClubCardPaymentAttempt" ADD COLUMN "autopayId" TEXT;
ALTER TABLE "ClubCardPaymentAttempt" ADD COLUMN "autopayRequest" JSONB;

CREATE TABLE "ClubAutopay" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "setupAttemptId" TEXT NOT NULL,
    "livePlanKey" TEXT,
    "status" "ClubAutopayStatus" NOT NULL DEFAULT 'PENDING',
    "providerCustomerId" TEXT,
    "providerCardId" TEXT,
    "cardLabel" VARCHAR(60),
    "payerEmail" VARCHAR(254),
    "consentVersion" INTEGER NOT NULL,
    "consentText" TEXT NOT NULL,
    "consentedAt" TIMESTAMP(3) NOT NULL,
    "companyTriedAt" TIMESTAMP(3),
    "linkVersion" INTEGER NOT NULL DEFAULT 1,
    "stoppedAt" TIMESTAMP(3),
    "stopReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubAutopay_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ClubAutopayItem" (
    "id" TEXT NOT NULL,
    "autopayId" TEXT NOT NULL,
    "chargeId" TEXT NOT NULL,
    "dueDate" VARCHAR(10) NOT NULL,
    "totalCents" INTEGER NOT NULL,
    "declineNoticeAt" TIMESTAMP(3),
    "gaveUpAt" TIMESTAMP(3),
    "gaveUpReason" TEXT,

    CONSTRAINT "ClubAutopayItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClubAutopay_setupAttemptId_key" ON "ClubAutopay"("setupAttemptId");
CREATE UNIQUE INDEX "ClubAutopay_livePlanKey_key" ON "ClubAutopay"("livePlanKey");
CREATE INDEX "ClubAutopay_planId_idx" ON "ClubAutopay"("planId");
CREATE INDEX "ClubAutopay_status_createdAt_idx" ON "ClubAutopay"("status", "createdAt");
CREATE INDEX "ClubAutopay_connectionId_idx" ON "ClubAutopay"("connectionId");
CREATE UNIQUE INDEX "ClubAutopayItem_autopayId_chargeId_key" ON "ClubAutopayItem"("autopayId", "chargeId");
CREATE INDEX "ClubAutopayItem_chargeId_idx" ON "ClubAutopayItem"("chargeId");

ALTER TABLE "ClubAutopay" ADD CONSTRAINT "ClubAutopay_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClubAutopay" ADD CONSTRAINT "ClubAutopay_planId_fkey" FOREIGN KEY ("planId") REFERENCES "ClubPaymentPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClubAutopay" ADD CONSTRAINT "ClubAutopay_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ClubPaymentConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClubAutopayItem" ADD CONSTRAINT "ClubAutopayItem_autopayId_fkey" FOREIGN KEY ("autopayId") REFERENCES "ClubAutopay"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClubAutopayItem" ADD CONSTRAINT "ClubAutopayItem_chargeId_fkey" FOREIGN KEY ("chargeId") REFERENCES "ClubCharge"("id") ON DELETE CASCADE ON UPDATE CASCADE;
