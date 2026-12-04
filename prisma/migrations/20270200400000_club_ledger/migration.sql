-- Optional club money ledger (#1693). Additive: one enum and one table. Nothing is written until a club switches the
-- `club-ledger` feature on and its director or deputy adds a line. Lines are voided, never deleted.
-- Applying it in production is a human step.

-- CreateEnum
CREATE TYPE "ClubLedgerEntryKind" AS ENUM ('INCOME', 'EXPENSE');

-- CreateTable
CREATE TABLE "ClubLedgerEntry" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "kind" "ClubLedgerEntryKind" NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "occurredOn" VARCHAR(10) NOT NULL,
    "category" VARCHAR(60) NOT NULL,
    "description" VARCHAR(200) NOT NULL,
    "counterparty" VARCHAR(120),
    "createdByAccountId" TEXT,
    "createdByUserId" TEXT,
    "updatedByAccountId" TEXT,
    "updatedByUserId" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidedByAccountId" TEXT,
    "voidedByUserId" TEXT,
    "voidReason" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClubLedgerEntry_organizationId_occurredOn_idx" ON "ClubLedgerEntry"("organizationId", "occurredOn");

-- AddForeignKey
ALTER TABLE "ClubLedgerEntry" ADD CONSTRAINT "ClubLedgerEntry_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
