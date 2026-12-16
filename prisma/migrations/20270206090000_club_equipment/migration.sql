-- #1699: optional club equipment inventory and loans. Additive only: two new tables, nothing changed on existing ones.
-- Deleting a roster member keeps their loans (the borrower link is cleared; the name stays). Deleting an item deletes its loans.

-- CreateTable
CREATE TABLE "ClubEquipmentItem" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "condition" VARCHAR(16) NOT NULL,
    "location" TEXT,
    "notes" TEXT,
    "createdByAccountId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubEquipmentItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubEquipmentLoan" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "borrowerMemberId" TEXT,
    "borrowerName" TEXT NOT NULL,
    "dueDate" VARCHAR(10) NOT NULL,
    "lentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "returnedAt" TIMESTAMP(3),
    "returnedCondition" VARCHAR(16),
    "createdByAccountId" TEXT,
    "createdByUserId" TEXT,
    "returnedByAccountId" TEXT,
    "returnedByUserId" TEXT,

    CONSTRAINT "ClubEquipmentLoan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClubEquipmentItem_organizationId_idx" ON "ClubEquipmentItem"("organizationId");

-- CreateIndex
CREATE INDEX "ClubEquipmentLoan_organizationId_returnedAt_idx" ON "ClubEquipmentLoan"("organizationId", "returnedAt");

-- CreateIndex
CREATE INDEX "ClubEquipmentLoan_itemId_idx" ON "ClubEquipmentLoan"("itemId");

-- CreateIndex
CREATE INDEX "ClubEquipmentLoan_borrowerMemberId_idx" ON "ClubEquipmentLoan"("borrowerMemberId");

-- AddForeignKey
ALTER TABLE "ClubEquipmentItem" ADD CONSTRAINT "ClubEquipmentItem_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubEquipmentLoan" ADD CONSTRAINT "ClubEquipmentLoan_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubEquipmentLoan" ADD CONSTRAINT "ClubEquipmentLoan_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "ClubEquipmentItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubEquipmentLoan" ADD CONSTRAINT "ClubEquipmentLoan_borrowerMemberId_fkey" FOREIGN KEY ("borrowerMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;
