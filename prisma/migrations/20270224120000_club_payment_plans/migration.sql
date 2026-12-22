-- Club payment plans (#2289). Additive: one table, seven nullable columns on "ClubCharge" and two new message kinds.
-- Existing charges are unchanged (no plan). Applying it in production is a human step.

-- AlterEnum
ALTER TYPE "MessageTemplateKey" ADD VALUE 'CLUB_CHARGE_PLAN_DUE';
ALTER TYPE "MessageTemplateKey" ADD VALUE 'CLUB_CHARGE_PLAN_REMINDER';

-- AlterTable
ALTER TABLE "ClubCharge" ADD COLUMN "planId" TEXT,
ADD COLUMN "planSequence" INTEGER,
ADD COLUMN "dueDate" VARCHAR(10),
ADD COLUMN "dueEmailSentAt" TIMESTAMP(3),
ADD COLUMN "lateReminderSentAt" TIMESTAMP(3),
ADD COLUMN "dueEmailMessageId" TEXT,
ADD COLUMN "lateReminderMessageId" TEXT;

-- CreateTable
CREATE TABLE "ClubPaymentPlan" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "rosterMemberId" TEXT,
    "description" VARCHAR(200) NOT NULL,
    "totalCents" INTEGER NOT NULL,
    "payerPaysCardFee" BOOLEAN NOT NULL DEFAULT true,
    "payerEmail" VARCHAR(254),
    "partCount" INTEGER NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "createdByAccountId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubPaymentPlan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClubPaymentPlan_organizationId_createdAt_idx" ON "ClubPaymentPlan"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "ClubPaymentPlan_rosterMemberId_idx" ON "ClubPaymentPlan"("rosterMemberId");

-- CreateIndex
CREATE UNIQUE INDEX "ClubCharge_planId_planSequence_key" ON "ClubCharge"("planId", "planSequence");

-- CreateIndex
CREATE INDEX "ClubCharge_status_dueDate_idx" ON "ClubCharge"("status", "dueDate");

-- AddForeignKey
ALTER TABLE "ClubCharge" ADD CONSTRAINT "ClubCharge_planId_fkey" FOREIGN KEY ("planId") REFERENCES "ClubPaymentPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubPaymentPlan" ADD CONSTRAINT "ClubPaymentPlan_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubPaymentPlan" ADD CONSTRAINT "ClubPaymentPlan_rosterMemberId_fkey" FOREIGN KEY ("rosterMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A plan is for a positive total in 2 to 6 parts.
ALTER TABLE "ClubPaymentPlan" ADD CONSTRAINT "ClubPaymentPlan_totalCents_positive" CHECK ("totalCents" > 0);
ALTER TABLE "ClubPaymentPlan" ADD CONSTRAINT "ClubPaymentPlan_partCount_range" CHECK ("partCount" BETWEEN 2 AND 6);
