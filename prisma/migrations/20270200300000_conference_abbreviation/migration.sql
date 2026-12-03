-- Branding in Platform settings (#2026): the short abbreviation a conference's printed forms use in their wording (for
-- example "IA-MO"). No default and no data written; a conference sets its own in Platform settings, and the seeded sample
-- site sets its own.

ALTER TABLE "PlatformSettings"
  ADD COLUMN "conferenceAbbreviation" TEXT;
