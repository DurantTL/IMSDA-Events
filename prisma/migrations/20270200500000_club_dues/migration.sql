-- Club dues, receipts and year-end summary for the optional club ledger (#1693, piece 2). Additive only: four nullable columns
-- on ClubLedgerEntry (a dues payment's member, method, check number and double-submit key), and two tables for the club's
-- dues amounts. Nothing is written until a club that has switched the ledger on sets dues or records a payment.
-- Applying it in production is a human step.

-- AlterTable
ALTER TABLE "ClubLedgerEntry" ADD COLUMN     "checkNumber" VARCHAR(40),
ADD COLUMN     "duesRosterMemberId" TEXT,
ADD COLUMN     "idempotencyKey" VARCHAR(80),
ADD COLUMN     "paymentMethod" VARCHAR(10);

-- CreateTable
CREATE TABLE "ClubDuesSetting" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clubYear" VARCHAR(7) NOT NULL,
    "defaultAmountCents" INTEGER NOT NULL,
    "youthAmountCents" INTEGER,
    "staffAmountCents" INTEGER,
    "adultAmountCents" INTEGER,
    "underageAmountCents" INTEGER,
    "updatedByAccountId" TEXT,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubDuesSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubDuesMemberAmount" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "rosterMemberId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "updatedByAccountId" TEXT,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubDuesMemberAmount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClubDuesSetting_organizationId_clubYear_key" ON "ClubDuesSetting"("organizationId", "clubYear");

-- CreateIndex
CREATE UNIQUE INDEX "ClubDuesMemberAmount_rosterMemberId_key" ON "ClubDuesMemberAmount"("rosterMemberId");

-- CreateIndex
CREATE INDEX "ClubDuesMemberAmount_organizationId_idx" ON "ClubDuesMemberAmount"("organizationId");

-- CreateIndex
CREATE INDEX "ClubLedgerEntry_duesRosterMemberId_idx" ON "ClubLedgerEntry"("duesRosterMemberId");

-- CreateIndex
CREATE UNIQUE INDEX "ClubLedgerEntry_organizationId_idempotencyKey_key" ON "ClubLedgerEntry"("organizationId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "ClubLedgerEntry" ADD CONSTRAINT "ClubLedgerEntry_duesRosterMemberId_fkey" FOREIGN KEY ("duesRosterMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubDuesSetting" ADD CONSTRAINT "ClubDuesSetting_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubDuesMemberAmount" ADD CONSTRAINT "ClubDuesMemberAmount_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubDuesMemberAmount" ADD CONSTRAINT "ClubDuesMemberAmount_rosterMemberId_fkey" FOREIGN KEY ("rosterMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;

