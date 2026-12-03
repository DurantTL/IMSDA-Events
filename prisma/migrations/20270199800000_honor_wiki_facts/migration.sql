-- #2111: optional Pathfinder Wiki facts on each honor. Additive only: four nullable columns, nothing backfilled.

-- AlterTable
ALTER TABLE "Honor" ADD COLUMN "skillLevel" INTEGER,
ADD COLUMN "yearIntroduced" INTEGER,
ADD COLUMN "approvalAuthority" TEXT,
ADD COLUMN "answerKeyUrl" TEXT;
