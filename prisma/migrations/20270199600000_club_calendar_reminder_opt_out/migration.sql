-- One-club opt-out for club calendar reminders (#2088). Additive: a CLUB_CALENDAR opt-out scope and a flag on an
-- unsubscribe link. Existing rows and links keep their meaning (the flag defaults to false). Applying it in production is
-- a human step.

-- AlterEnum
ALTER TYPE "EmailAnnouncementOptOutScope" ADD VALUE 'CLUB_CALENDAR';

-- AlterTable
ALTER TABLE "EmailUnsubscribeToken" ADD COLUMN "calendar" BOOLEAN NOT NULL DEFAULT false;
