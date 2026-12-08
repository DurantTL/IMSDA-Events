-- Master Guide conference approval (#1698), the last step of the chain. Additive only: two nullable columns on
-- "MasterGuideCandidate" (when the conference approved, and which staff user) and an index for the investiture list. The
-- status column is text, so the new CONFERENCE_APPROVED value needs no enum change. No row is changed. Applying it in
-- production is a human step.

-- AlterTable
ALTER TABLE "MasterGuideCandidate" ADD COLUMN "conferenceApprovedAt" TIMESTAMP(3);
ALTER TABLE "MasterGuideCandidate" ADD COLUMN "conferenceApprovedByUserId" TEXT;

-- CreateIndex
CREATE INDEX "MasterGuideCandidate_conferenceApprovedAt_idx" ON "MasterGuideCandidate"("conferenceApprovedAt");
