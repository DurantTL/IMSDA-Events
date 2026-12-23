-- Square card payment for merchandise orders (#147). Off by default on every catalog.
ALTER TABLE "MerchandiseCatalog" ADD COLUMN "onlinePaymentEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "MerchandiseCardPayment" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "clientIdempotencyKey" TEXT NOT NULL,
    "providerIdempotencyKey" TEXT NOT NULL,
    "requestFingerprint" TEXT NOT NULL,
    "activeRegistrationKey" TEXT,
    "amountCents" INTEGER NOT NULL,
    "feeCents" INTEGER NOT NULL DEFAULT 0,
    "status" "PaymentAttemptStatus" NOT NULL DEFAULT 'PROCESSING',
    "providerPaymentId" TEXT,
    "providerStatus" TEXT,
    "failureCode" TEXT,
    "failureMessage" TEXT,
    "needsReviewReason" TEXT,
    "requestCount" INTEGER NOT NULL DEFAULT 1,
    "lastRequestedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MerchandiseCardPayment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MerchandiseCardPayment_clientIdempotencyKey_key" ON "MerchandiseCardPayment"("clientIdempotencyKey");
CREATE UNIQUE INDEX "MerchandiseCardPayment_providerIdempotencyKey_key" ON "MerchandiseCardPayment"("providerIdempotencyKey");
CREATE UNIQUE INDEX "MerchandiseCardPayment_activeRegistrationKey_key" ON "MerchandiseCardPayment"("activeRegistrationKey");
CREATE UNIQUE INDEX "MerchandiseCardPayment_providerPaymentId_key" ON "MerchandiseCardPayment"("providerPaymentId");
CREATE INDEX "MerchandiseCardPayment_orderId_createdAt_idx" ON "MerchandiseCardPayment"("orderId", "createdAt");
CREATE INDEX "MerchandiseCardPayment_eventId_status_idx" ON "MerchandiseCardPayment"("eventId", "status");

ALTER TABLE "MerchandiseCardPayment" ADD CONSTRAINT "MerchandiseCardPayment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MerchandiseOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
