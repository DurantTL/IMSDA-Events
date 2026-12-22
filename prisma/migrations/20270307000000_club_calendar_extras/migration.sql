-- Club calendar extras (#1999). Additive: two nullable or defaulted columns on existing tables and one new table. Nothing
-- existing changes, no club gets a series or a family reminder until its director or deputy turns it on, and a family
-- reminder switch defaults to off. Applying it in production is a human step.

-- AlterTable: the id that ties the meetings made by one "repeats" choice together.
ALTER TABLE "ClubCalendarItem" ADD COLUMN "seriesId" TEXT;

-- AlterTable: the family reminder switch (off) and when reminders and the switch were last on together.
ALTER TABLE "ClubCalendarReminderSetting" ADD COLUMN "includeFamilies" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ClubCalendarReminderSetting" ADD COLUMN "familiesActiveSince" TIMESTAMP(3);
ALTER TABLE "ClubCalendarReminderSetting" ADD COLUMN "familiesPreviousDays" INTEGER;
ALTER TABLE "ClubCalendarReminderSetting" ADD COLUMN "familiesDaysChangedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ClubCalendarFamilyReminderLog" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "itemDate" VARCHAR(10) NOT NULL,
    "organizationId" TEXT NOT NULL,
    "recipients" INTEGER NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubCalendarFamilyReminderLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClubCalendarItem_organizationId_seriesId_idx" ON "ClubCalendarItem"("organizationId", "seriesId");

-- CreateIndex
CREATE UNIQUE INDEX "ClubCalendarFamilyReminderLog_itemId_itemDate_key" ON "ClubCalendarFamilyReminderLog"("itemId", "itemDate");

-- CreateIndex
CREATE INDEX "ClubCalendarFamilyReminderLog_organizationId_idx" ON "ClubCalendarFamilyReminderLog"("organizationId");

-- AddForeignKey
ALTER TABLE "ClubCalendarFamilyReminderLog" ADD CONSTRAINT "ClubCalendarFamilyReminderLog_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "ClubCalendarItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
