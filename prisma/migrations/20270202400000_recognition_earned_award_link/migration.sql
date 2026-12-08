-- A recognition can also record one earned award for the member (#2170). Additive only: one nullable setup column on the
-- recognition (event tag) and one nullable link on a mark. No row is changed or removed. Applying it in production is a human step.

-- AlterTable
ALTER TABLE "EventTag" ADD COLUMN "earnedAwardId" TEXT;
ALTER TABLE "AttendeeTagAssignment" ADD COLUMN "awardNeedId" TEXT;

-- CreateIndex
CREATE INDEX "EventTag_earnedAwardId_idx" ON "EventTag"("earnedAwardId");
CREATE INDEX "AttendeeTagAssignment_awardNeedId_idx" ON "AttendeeTagAssignment"("awardNeedId");

-- AddForeignKey. Deleting a catalog item or a need clears the link instead of blocking.
ALTER TABLE "EventTag" ADD CONSTRAINT "EventTag_earnedAwardId_fkey" FOREIGN KEY ("earnedAwardId") REFERENCES "ClubSupplyItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AttendeeTagAssignment" ADD CONSTRAINT "AttendeeTagAssignment_awardNeedId_fkey" FOREIGN KEY ("awardNeedId") REFERENCES "ClubOrderNeed"("id") ON DELETE SET NULL ON UPDATE CASCADE;
