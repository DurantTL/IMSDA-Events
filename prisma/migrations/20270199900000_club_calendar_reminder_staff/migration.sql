-- Club calendar reminders can also go to the club's registrars and reporters (#1999). Additive: the switch defaults to
-- false, so existing clubs keep sending to the director and deputy only. Applying it in production is a human step.

-- AlterTable
ALTER TABLE "ClubCalendarReminderSetting" ADD COLUMN "includeRegistrarsAndReporters" BOOLEAN NOT NULL DEFAULT false;
