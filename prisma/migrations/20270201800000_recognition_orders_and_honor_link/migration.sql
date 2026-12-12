-- Event recognitions feed a club's order list and can record an honor (#1683). Additive only: one new order source value, two
-- nullable setup columns on the recognition (event tag) and one nullable link on a mark. No row is changed or removed and no
-- EventModule row is written, so no event gains the tool. Applying it in production is a human step.

-- AlterEnum
ALTER TYPE "ClubOrderSourceType" ADD VALUE 'RECOGNITION';

-- AlterTable
ALTER TABLE "EventTag" ADD COLUMN "orderItemId" TEXT;
ALTER TABLE "EventTag" ADD COLUMN "honorId" TEXT;
ALTER TABLE "AttendeeTagAssignment" ADD COLUMN "honorEntryId" TEXT;

-- CreateIndex
CREATE INDEX "EventTag_orderItemId_idx" ON "EventTag"("orderItemId");
CREATE INDEX "EventTag_honorId_idx" ON "EventTag"("honorId");
CREATE INDEX "AttendeeTagAssignment_honorEntryId_idx" ON "AttendeeTagAssignment"("honorEntryId");

-- AddForeignKey. Deleting a catalog item, an honor or an honor entry clears the link instead of blocking.
ALTER TABLE "EventTag" ADD CONSTRAINT "EventTag_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "ClubSupplyItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "EventTag" ADD CONSTRAINT "EventTag_honorId_fkey" FOREIGN KEY ("honorId") REFERENCES "Honor"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AttendeeTagAssignment" ADD CONSTRAINT "AttendeeTagAssignment_honorEntryId_fkey" FOREIGN KEY ("honorEntryId") REFERENCES "MemberHonorEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
