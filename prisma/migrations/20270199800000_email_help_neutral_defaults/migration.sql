-- Branding in Platform settings (#2026, slice 3): the footer help contact no longer defaults to one organization's office
-- for a new database. A row that already exists keeps its saved value; the seeded site sets its own contact.

ALTER TABLE "PlatformSettings"
  ALTER COLUMN "emailHelpEmail" DROP DEFAULT,
  ALTER COLUMN "emailHelpPhone" DROP DEFAULT;
