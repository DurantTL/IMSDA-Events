-- Event recognitions follow-ups (#1683). An Area Coordinator marks a recognition from the coordinator portal, and a coordinator is an
-- attendee account, not a staff user, so a mark can now name either: two nullable account columns beside the two user columns, and the
-- applied-by user column stops being required. A check keeps every mark naming one of the two. No row is changed or removed and no
-- EventModule row is written, so no event gains the tool. Applying it in production is a human step.

-- AlterTable
ALTER TABLE "AttendeeTagAssignment" ALTER COLUMN "appliedByUserId" DROP NOT NULL;
ALTER TABLE "AttendeeTagAssignment" ADD COLUMN "appliedByAttendeeAccountId" TEXT;
ALTER TABLE "AttendeeTagAssignment" ADD COLUMN "removedByAttendeeAccountId" TEXT;

-- Every existing row has a user, so the check holds for them.
ALTER TABLE "AttendeeTagAssignment" ADD CONSTRAINT "AttendeeTagAssignment_applied_by_present_check"
  CHECK ("appliedByUserId" IS NOT NULL OR "appliedByAttendeeAccountId" IS NOT NULL);

-- CreateIndex
CREATE INDEX "AttendeeTagAssignment_appliedByAttendeeAccountId_idx" ON "AttendeeTagAssignment"("appliedByAttendeeAccountId");
CREATE INDEX "AttendeeTagAssignment_removedByAttendeeAccountId_idx" ON "AttendeeTagAssignment"("removedByAttendeeAccountId");

-- AddForeignKey
ALTER TABLE "AttendeeTagAssignment" ADD CONSTRAINT "AttendeeTagAssignment_appliedByAttendeeAccountId_fkey" FOREIGN KEY ("appliedByAttendeeAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AttendeeTagAssignment" ADD CONSTRAINT "AttendeeTagAssignment_removedByAttendeeAccountId_fkey" FOREIGN KEY ("removedByAttendeeAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
