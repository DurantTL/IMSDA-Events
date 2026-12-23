-- Area Coordinator review of the Adventurer monthly report. Additive: a switch (off) and four nullable columns.
ALTER TABLE "AdventurerMonthlyReportSetting" ADD COLUMN "areaReview" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "AdventurerMonthlyReport" ADD COLUMN "reviewOutcome" "MonthlyRecordItemOutcome",
ADD COLUMN "reviewNote" TEXT,
ADD COLUMN "reviewedAt" TIMESTAMP(3),
ADD COLUMN "reviewedByAccountId" TEXT;

ALTER TABLE "AdventurerMonthlyReport" ADD CONSTRAINT "AdventurerMonthlyReport_reviewedByAccountId_fkey" FOREIGN KEY ("reviewedByAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
