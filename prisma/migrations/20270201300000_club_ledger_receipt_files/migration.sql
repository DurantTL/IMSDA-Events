-- Club ledger receipt uploads (#1693, piece 3). Additive: eight nullable columns on "ClubLedgerEntry". A line with no
-- receipt keeps them all null, so nothing changes for clubs that do not use the ledger or never attach one. The file bytes
-- live in the shared asset storage directory, not in the database. Applying it in production is a human step.

-- AlterTable
ALTER TABLE "ClubLedgerEntry" ADD COLUMN "receiptStorageKey" VARCHAR(200),
ADD COLUMN "receiptFileName" VARCHAR(120),
ADD COLUMN "receiptContentType" VARCHAR(40),
ADD COLUMN "receiptByteSize" INTEGER,
ADD COLUMN "receiptChecksum" VARCHAR(64),
ADD COLUMN "receiptAddedAt" TIMESTAMP(3),
ADD COLUMN "receiptAddedByAccountId" TEXT,
ADD COLUMN "receiptAddedByUserId" TEXT;
