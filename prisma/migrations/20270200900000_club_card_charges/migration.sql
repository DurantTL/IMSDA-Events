-- Club card payments, part 2 (#2094). Additive: three enums, three tables and two new message kinds. Nothing is written
-- until a club with an approved card-payment connection (#2093) creates a charge. The event card path
-- ("PaymentAttempt", "Payment", "SquareWebhookEvent") is not touched. Applying it in production is a human step.

-- CreateEnum
CREATE TYPE "ClubChargeSourceKind" AS ENUM ('MANUAL', 'DUES', 'FORM_REPLY');

-- CreateEnum
CREATE TYPE "ClubChargeStatus" AS ENUM ('OPEN', 'PAID', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ClubCardPaymentAttemptStatus" AS ENUM ('PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELED');

-- AlterEnum

ALTER TYPE "MessageTemplateKey" ADD VALUE 'CLUB_CHARGE_LINK';
ALTER TYPE "MessageTemplateKey" ADD VALUE 'CLUB_CHARGE_RECEIPT';

-- CreateTable
CREATE TABLE "ClubCharge" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "rosterMemberId" TEXT,
    "description" VARCHAR(200) NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "payerPaysCardFee" BOOLEAN NOT NULL DEFAULT true,
    "sourceKind" "ClubChargeSourceKind" NOT NULL DEFAULT 'MANUAL',
    "status" "ClubChargeStatus" NOT NULL DEFAULT 'OPEN',
    "paidAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "payTokenHash" TEXT,
    "createdByAccountId" TEXT,
    "createdByUserId" TEXT,
    "updatedByAccountId" TEXT,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubCharge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubCardPaymentAttempt" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "chargeId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'SQUARE',
    "environment" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "providerLocationId" TEXT NOT NULL,
    "clientIdempotencyKey" TEXT NOT NULL,
    "providerIdempotencyKey" TEXT NOT NULL,
    "activeChargeKey" TEXT,
    "amountCents" INTEGER NOT NULL,
    "surchargeCents" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "payerEmail" VARCHAR(254),
    "status" "ClubCardPaymentAttemptStatus" NOT NULL DEFAULT 'PROCESSING',
    "providerPaymentId" TEXT,
    "providerStatus" TEXT,
    "providerStatusAt" TIMESTAMP(3),
    "failureCode" TEXT,
    "failureMessage" TEXT,
    "receiptMessageId" TEXT,
    "requestCount" INTEGER NOT NULL DEFAULT 1,
    "lastRequestedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubCardPaymentAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubCardWebhookEvent" (
    "id" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "merchantId" TEXT,
    "objectId" TEXT,
    "attemptId" TEXT,
    "outcome" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubCardWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClubCharge_payTokenHash_key" ON "ClubCharge"("payTokenHash");

-- CreateIndex
CREATE INDEX "ClubCharge_organizationId_status_createdAt_idx" ON "ClubCharge"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ClubCharge_rosterMemberId_idx" ON "ClubCharge"("rosterMemberId");

-- CreateIndex
CREATE UNIQUE INDEX "ClubCardPaymentAttempt_clientIdempotencyKey_key" ON "ClubCardPaymentAttempt"("clientIdempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ClubCardPaymentAttempt_providerIdempotencyKey_key" ON "ClubCardPaymentAttempt"("providerIdempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ClubCardPaymentAttempt_activeChargeKey_key" ON "ClubCardPaymentAttempt"("activeChargeKey");

-- CreateIndex
CREATE UNIQUE INDEX "ClubCardPaymentAttempt_providerPaymentId_key" ON "ClubCardPaymentAttempt"("providerPaymentId");

-- CreateIndex
CREATE INDEX "ClubCardPaymentAttempt_chargeId_createdAt_idx" ON "ClubCardPaymentAttempt"("chargeId", "createdAt");

-- CreateIndex
CREATE INDEX "ClubCardPaymentAttempt_organizationId_status_createdAt_idx" ON "ClubCardPaymentAttempt"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ClubCardPaymentAttempt_status_createdAt_idx" ON "ClubCardPaymentAttempt"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClubCardWebhookEvent_providerEventId_key" ON "ClubCardWebhookEvent"("providerEventId");

-- CreateIndex
CREATE INDEX "ClubCardWebhookEvent_objectId_occurredAt_idx" ON "ClubCardWebhookEvent"("objectId", "occurredAt");

-- CreateIndex
CREATE INDEX "ClubCardWebhookEvent_receivedAt_idx" ON "ClubCardWebhookEvent"("receivedAt");

-- AddForeignKey
ALTER TABLE "ClubCharge" ADD CONSTRAINT "ClubCharge_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubCharge" ADD CONSTRAINT "ClubCharge_rosterMemberId_fkey" FOREIGN KEY ("rosterMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubCardPaymentAttempt" ADD CONSTRAINT "ClubCardPaymentAttempt_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubCardPaymentAttempt" ADD CONSTRAINT "ClubCardPaymentAttempt_chargeId_fkey" FOREIGN KEY ("chargeId") REFERENCES "ClubCharge"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubCardPaymentAttempt" ADD CONSTRAINT "ClubCardPaymentAttempt_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ClubPaymentConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubCardWebhookEvent" ADD CONSTRAINT "ClubCardWebhookEvent_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "ClubCardPaymentAttempt"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A charge and an attempt are always for a positive amount.
ALTER TABLE "ClubCharge" ADD CONSTRAINT "ClubCharge_amountCents_positive" CHECK ("amountCents" > 0);
ALTER TABLE "ClubCardPaymentAttempt" ADD CONSTRAINT "ClubCardPaymentAttempt_amountCents_positive" CHECK ("amountCents" > 0);
