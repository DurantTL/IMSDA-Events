-- Branding in Platform settings (#2026, slice 1): five new optional columns, backfilled for the existing site so nothing
-- an attendee sees changes, and neutral schema defaults for new databases. Existing rows keep their saved values.

ALTER TABLE "PlatformSettings"
  ADD COLUMN "shortName" TEXT,
  ADD COLUMN "productName" TEXT,
  ADD COLUMN "productDescriptor" TEXT,
  ADD COLUMN "regionLine" TEXT,
  ADD COLUMN "clubHelpEmail" TEXT;

-- The values the product shows today. Only fills a column that is still empty.
UPDATE "PlatformSettings"
SET
  "shortName" = COALESCE("shortName", 'IMSDA'),
  "productName" = COALESCE("productName", 'IMAdventist'),
  "productDescriptor" = COALESCE("productDescriptor", 'Events & Club Ministry'),
  "regionLine" = COALESCE("regionLine", 'Iowa and Missouri'),
  "clubHelpEmail" = COALESCE("clubHelpEmail", 'youth@imsda.org');

-- Neutral defaults for a new row. A row that already exists keeps its saved value.
ALTER TABLE "PlatformSettings"
  ALTER COLUMN "organizationName" SET DEFAULT 'Events',
  ALTER COLUMN "defaultSenderName" SET DEFAULT 'Events',
  ALTER COLUMN "emailHeaderName" SET DEFAULT 'Events',
  ALTER COLUMN "emailClubHeaderName" SET DEFAULT 'Events';
