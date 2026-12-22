-- AlterTable
ALTER TABLE "MasterGuideCandidate" ADD COLUMN "requirementEdition" TEXT NOT NULL DEFAULT 'nad-2024';

-- CreateTable
CREATE TABLE "MasterGuideRequirementRecord" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "edition" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "completedOn" DATE NOT NULL,
    "initials" TEXT NOT NULL,
    "recordedByAccountId" TEXT,
    "recordedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MasterGuideRequirementRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MasterGuideRequirementRecord_candidateId_edition_itemKey_key" ON "MasterGuideRequirementRecord"("candidateId", "edition", "itemKey");

-- AddForeignKey
ALTER TABLE "MasterGuideRequirementRecord" ADD CONSTRAINT "MasterGuideRequirementRecord_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "MasterGuideCandidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
