-- A second, friendly Monthly Record reminder before the due date: each kind goes once per club per month.
CREATE TYPE "MonthlyRecordReminderKind" AS ENUM ('EARLY', 'OVERDUE');

-- Every row written before this migration was the after-the-due-date reminder.
ALTER TABLE "MonthlyRecordReminderLog" ADD COLUMN "kind" "MonthlyRecordReminderKind" NOT NULL DEFAULT 'OVERDUE';

DROP INDEX "MonthlyRecordReminderLog_organizationId_reportMonth_key";

CREATE UNIQUE INDEX "MonthlyRecordReminderLog_organizationId_reportMonth_kind_key" ON "MonthlyRecordReminderLog"("organizationId", "reportMonth", "kind");
