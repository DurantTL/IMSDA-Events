-- Camp store slice 1 (#94): store items and an append-only stock ledger. No money is recorded.
CREATE TYPE "CampStoreMovementType" AS ENUM ('RECEIVED', 'COUNT_CORRECTION', 'DAMAGED_LOST', 'ADJUSTMENT', 'SALE', 'RETURN');

CREATE TABLE "CampStoreItem" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "priceCents" INTEGER NOT NULL,
    "taxable" BOOLEAN NOT NULL DEFAULT false,
    "sku" TEXT,
    "lowStockLevel" INTEGER,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "onHand" INTEGER NOT NULL DEFAULT 0,
    "merchandiseVariantId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampStoreItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CampStoreItem_priceCents_check" CHECK ("priceCents" >= 0),
    CONSTRAINT "CampStoreItem_lowStockLevel_check" CHECK ("lowStockLevel" IS NULL OR "lowStockLevel" >= 0),
    CONSTRAINT "CampStoreItem_onHand_check" CHECK ("onHand" >= 0)
);

CREATE TABLE "CampStoreStockMovement" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "type" "CampStoreMovementType" NOT NULL,
    "quantityDelta" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "reason" TEXT,
    "clientRequestId" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampStoreStockMovement_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CampStoreStockMovement_balanceAfter_check" CHECK ("balanceAfter" >= 0)
);

CREATE UNIQUE INDEX "CampStoreItem_eventId_merchandiseVariantId_key" ON "CampStoreItem"("eventId", "merchandiseVariantId");
CREATE INDEX "CampStoreItem_eventId_isArchived_name_idx" ON "CampStoreItem"("eventId", "isArchived", "name");
CREATE UNIQUE INDEX "CampStoreStockMovement_eventId_clientRequestId_key" ON "CampStoreStockMovement"("eventId", "clientRequestId");
CREATE INDEX "CampStoreStockMovement_itemId_createdAt_idx" ON "CampStoreStockMovement"("itemId", "createdAt");

ALTER TABLE "CampStoreItem" ADD CONSTRAINT "CampStoreItem_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CampStoreItem" ADD CONSTRAINT "CampStoreItem_merchandiseVariantId_fkey" FOREIGN KEY ("merchandiseVariantId") REFERENCES "MerchandiseProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CampStoreStockMovement" ADD CONSTRAINT "CampStoreStockMovement_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "CampStoreItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
