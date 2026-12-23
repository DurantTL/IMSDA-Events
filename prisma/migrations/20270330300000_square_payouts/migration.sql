-- Copies of Square payouts and their lines (#2340). Read from Square; nothing here changes a balance.
CREATE TABLE "SquarePayout" (
    "id" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "providerPayoutId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "arrivalDate" TEXT,
    "amountCents" INTEGER NOT NULL,
    "providerCreatedAt" TIMESTAMP(3) NOT NULL,
    "providerVersion" INTEGER NOT NULL,
    "entriesVersion" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SquarePayout_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SquarePayoutEntry" (
    "id" TEXT NOT NULL,
    "payoutId" TEXT NOT NULL,
    "providerEntryId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "grossCents" INTEGER NOT NULL,
    "feeCents" INTEGER NOT NULL,
    "netCents" INTEGER NOT NULL,
    "providerPaymentId" TEXT,
    "providerRefundId" TEXT,
    CONSTRAINT "SquarePayoutEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SquarePayoutSync" (
    "environment" TEXT NOT NULL,
    "lastAttemptAt" TIMESTAMP(3),
    "lastSucceededAt" TIMESTAMP(3),
    "lastError" TEXT,
    "pendingPayouts" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "SquarePayoutSync_pkey" PRIMARY KEY ("environment")
);

CREATE UNIQUE INDEX "SquarePayout_environment_providerPayoutId_key" ON "SquarePayout"("environment", "providerPayoutId");
CREATE INDEX "SquarePayout_environment_providerCreatedAt_idx" ON "SquarePayout"("environment", "providerCreatedAt");
CREATE UNIQUE INDEX "SquarePayoutEntry_payoutId_providerEntryId_key" ON "SquarePayoutEntry"("payoutId", "providerEntryId");
CREATE INDEX "SquarePayoutEntry_providerPaymentId_idx" ON "SquarePayoutEntry"("providerPaymentId");
CREATE INDEX "SquarePayoutEntry_providerRefundId_idx" ON "SquarePayoutEntry"("providerRefundId");

ALTER TABLE "SquarePayoutEntry" ADD CONSTRAINT "SquarePayoutEntry_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "SquarePayout"("id") ON DELETE CASCADE ON UPDATE CASCADE;
