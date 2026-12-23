-- Optional day passes (#1706): staff-defined pass types per event, buyer orders without naming each person, and unpaid holds that lapse by time. No price, quantity, order limit or hold time is inserted here.
-- CreateEnum
CREATE TYPE "DayPassOrderStatus" AS ENUM ('PENDING', 'PAID', 'CANCELLED');

-- CreateTable
CREATE TABLE "DayPassSettings" (
    "eventId" TEXT NOT NULL,
    "holdMinutes" INTEGER NOT NULL,
    "maxUnpaidPerEmail" INTEGER,
    "updatedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DayPassSettings_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "DayPassType" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "validOn" DATE NOT NULL,
    "priceCents" INTEGER NOT NULL,
    "quantityLimit" INTEGER NOT NULL,
    "unpaidHoldLimit" INTEGER NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DayPassType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DayPassOrder" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "confirmationCode" TEXT NOT NULL,
    "buyerName" TEXT,
    "buyerEmail" TEXT,
    "buyerClearedAt" TIMESTAMP(3),
    "buyerClearedByUserId" TEXT,
    "status" "DayPassOrderStatus" NOT NULL DEFAULT 'PENDING',
    "totalCents" INTEGER NOT NULL,
    "holdExpiresAt" TIMESTAMP(3) NOT NULL,
    "clientRequestId" TEXT NOT NULL,
    "requestFingerprint" TEXT NOT NULL,
    "paymentMethod" "PaymentMethod",
    "paymentReference" TEXT,
    "paidAt" TIMESTAMP(3),
    "paidByUserId" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelledByUserId" TEXT,
    "cancelReason" TEXT,
    "actionRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DayPassOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DayPassOrderLine" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "typeId" TEXT NOT NULL,
    "nameSnapshot" TEXT NOT NULL,
    "validOnSnapshot" DATE NOT NULL,
    "unitPriceCentsSnapshot" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "lineTotalCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DayPassOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DayPassType_eventId_isActive_validOn_idx" ON "DayPassType"("eventId", "isActive", "validOn");

-- CreateIndex
CREATE UNIQUE INDEX "DayPassType_eventId_name_validOn_key" ON "DayPassType"("eventId", "name", "validOn");

-- CreateIndex
CREATE INDEX "DayPassOrder_eventId_status_createdAt_idx" ON "DayPassOrder"("eventId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "DayPassOrder_eventId_buyerEmail_status_idx" ON "DayPassOrder"("eventId", "buyerEmail", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DayPassOrder_eventId_clientRequestId_key" ON "DayPassOrder"("eventId", "clientRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "DayPassOrder_eventId_confirmationCode_key" ON "DayPassOrder"("eventId", "confirmationCode");

-- CreateIndex
CREATE INDEX "DayPassOrderLine_typeId_idx" ON "DayPassOrderLine"("typeId");

-- CreateIndex
CREATE INDEX "DayPassOrderLine_eventId_idx" ON "DayPassOrderLine"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "DayPassOrderLine_orderId_typeId_key" ON "DayPassOrderLine"("orderId", "typeId");

-- AddForeignKey
ALTER TABLE "DayPassSettings" ADD CONSTRAINT "DayPassSettings_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DayPassType" ADD CONSTRAINT "DayPassType_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DayPassOrder" ADD CONSTRAINT "DayPassOrder_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DayPassOrderLine" ADD CONSTRAINT "DayPassOrderLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "DayPassOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DayPassOrderLine" ADD CONSTRAINT "DayPassOrderLine_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DayPassOrderLine" ADD CONSTRAINT "DayPassOrderLine_typeId_fkey" FOREIGN KEY ("typeId") REFERENCES "DayPassType"("id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- The database also refuses values the application never writes.
ALTER TABLE "DayPassSettings" ADD CONSTRAINT "DayPassSettings_holdMinutes_check" CHECK ("holdMinutes" BETWEEN 5 AND 10080);
ALTER TABLE "DayPassSettings" ADD CONSTRAINT "DayPassSettings_maxUnpaidPerEmail_check" CHECK ("maxUnpaidPerEmail" IS NULL OR "maxUnpaidPerEmail" BETWEEN 1 AND 200);
ALTER TABLE "DayPassType" ADD CONSTRAINT "DayPassType_price_check" CHECK ("priceCents" > 0);
ALTER TABLE "DayPassType" ADD CONSTRAINT "DayPassType_limit_check" CHECK ("quantityLimit" > 0 AND "unpaidHoldLimit" > 0 AND "unpaidHoldLimit" <= "quantityLimit");
ALTER TABLE "DayPassOrder" ADD CONSTRAINT "DayPassOrder_total_check" CHECK ("totalCents" > 0);
-- Buyer details are cleared only from an order that was never paid.
ALTER TABLE "DayPassOrder" ADD CONSTRAINT "DayPassOrder_clear_check" CHECK ("buyerClearedAt" IS NULL OR "paidAt" IS NULL);
ALTER TABLE "DayPassOrderLine" ADD CONSTRAINT "DayPassOrderLine_quantity_check" CHECK ("quantity" > 0 AND "lineTotalCents" = "quantity" * "unitPriceCentsSnapshot");
