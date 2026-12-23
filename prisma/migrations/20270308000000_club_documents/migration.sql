-- #1708: optional club document store (uploaded files). Additive only: one new table, nothing changed on existing ones.
-- The files themselves are in the shared asset storage under club-documents/<organizationId>/ (see docs/CLUB-DOCUMENTS.md).

-- CreateTable
CREATE TABLE "ClubDocument" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "contentType" VARCHAR(64) NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "uploadedByAccountId" TEXT,
    "uploadedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClubDocument_storageKey_key" ON "ClubDocument"("storageKey");

-- CreateIndex
CREATE INDEX "ClubDocument_organizationId_createdAt_idx" ON "ClubDocument"("organizationId", "createdAt");

-- AddForeignKey
ALTER TABLE "ClubDocument" ADD CONSTRAINT "ClubDocument_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
