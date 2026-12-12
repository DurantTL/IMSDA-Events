-- Club card payments, part 3 (#2095). Additive: four nullable or defaulted columns on "ClubCharge" and one new table for
-- completed refunds. Nothing is written until a club's own payment account sends a signed refund notice. The event card
-- path ("Payment", "Refund", "SquareWebhookEvent") is not touched. Applying it in production is a human step.

-- AlterTable
ALTER TABLE "ClubCharge" ADD COLUMN "paidCents" INTEGER,
ADD COLUMN "paidByAttemptId" TEXT,
ADD COLUMN "refundedCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "lastRefundedAt" TIMESTAMP(3);

-- Back-fill: a charge already paid by card before this migration points at the one attempt that was counted for it
-- (succeeded with no review code), so a later refund of that payment is counted on the charge.
UPDATE "ClubCharge" c
SET "paidByAttemptId" = a."id", "paidCents" = COALESCE(c."paidCents", a."amountCents")
FROM "ClubCardPaymentAttempt" a
WHERE a."chargeId" = c."id"
  AND c."status" = 'PAID'
  AND a."status" = 'SUCCEEDED'
  AND a."failureCode" IS NULL
  AND c."paidByAttemptId" IS NULL;

-- CreateTable
CREATE TABLE "ClubChargeRefund" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "chargeId" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "providerRefundId" TEXT NOT NULL,
    "providerPaymentId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "refundedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubChargeRefund_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClubChargeRefund_providerRefundId_key" ON "ClubChargeRefund"("providerRefundId");

-- CreateIndex
CREATE INDEX "ClubChargeRefund_chargeId_refundedAt_idx" ON "ClubChargeRefund"("chargeId", "refundedAt");

-- CreateIndex
CREATE INDEX "ClubChargeRefund_organizationId_refundedAt_idx" ON "ClubChargeRefund"("organizationId", "refundedAt");

-- AddForeignKey
ALTER TABLE "ClubChargeRefund" ADD CONSTRAINT "ClubChargeRefund_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubChargeRefund" ADD CONSTRAINT "ClubChargeRefund_chargeId_fkey" FOREIGN KEY ("chargeId") REFERENCES "ClubCharge"("id") ON DELETE CASCADE ON UPDATE CASCADE;
