-- Branding in Platform settings (#2026, slice 3): the footer help email and phone lose their column defaults, so the
-- schema itself no longer names one organization's office. A row that already exists keeps its saved value, and this
-- migration writes no row. Earlier migrations (the email layout settings and the branding backfill) still write the
-- IMSDA values into the row on a fresh database; a new conference's setup step (part 4) clears them, and the seeded
-- sample site sets its own contact.

ALTER TABLE "PlatformSettings"
  ALTER COLUMN "emailHelpEmail" DROP DEFAULT,
  ALTER COLUMN "emailHelpPhone" DROP DEFAULT;
