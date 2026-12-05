-- #2099: help access for club-made forms. Additive only: one new enum and one new table; no existing table or row changes.

-- CreateEnum
CREATE TYPE "ClubMadeFormHelperKind" AS ENUM ('AREA_COORDINATOR', 'STAFF');

-- CreateTable
CREATE TABLE "ClubMadeFormHelpGrant" (
    "id" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "helperKind" "ClubMadeFormHelperKind" NOT NULL,
    "helperId" TEXT NOT NULL,
    "grantedByAccountId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedByAccountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubMadeFormHelpGrant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClubMadeFormHelpGrant_formId_revokedAt_idx" ON "ClubMadeFormHelpGrant"("formId", "revokedAt");

-- CreateIndex
CREATE INDEX "ClubMadeFormHelpGrant_helperKind_helperId_revokedAt_idx" ON "ClubMadeFormHelpGrant"("helperKind", "helperId", "revokedAt");

-- CreateIndex
CREATE INDEX "ClubMadeFormHelpGrant_organizationId_idx" ON "ClubMadeFormHelpGrant"("organizationId");

-- AddForeignKey
ALTER TABLE "ClubMadeFormHelpGrant" ADD CONSTRAINT "ClubMadeFormHelpGrant_formId_fkey" FOREIGN KEY ("formId") REFERENCES "ClubMadeForm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubMadeFormHelpGrant" ADD CONSTRAINT "ClubMadeFormHelpGrant_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
