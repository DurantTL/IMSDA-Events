-- Branding in Platform settings (#2026): one optional line printed on paper forms such as the team form. No default and no
-- data written; a conference sets its own in Platform settings, and the seeded sample site sets its own.

ALTER TABLE "PlatformSettings"
  ADD COLUMN "youthOfficeMailingAddress" TEXT;
