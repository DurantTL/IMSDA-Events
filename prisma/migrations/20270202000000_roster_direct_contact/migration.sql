-- Direct contact by the conference youth director (#1685): additive columns, plus one back-fill (Caleb, Dec 8): youth already on a roster start as AGREED; directors confirm at next renewal.
CREATE TYPE "ClubRosterDirectContact" AS ENUM ('AGREED', 'DECLINED', 'WITHDRAWN');

ALTER TABLE "ClubRosterMember"
ADD COLUMN     "directContact" "ClubRosterDirectContact",
ADD COLUMN     "directContactChangedAt" TIMESTAMP(3),
ADD COLUMN     "directContactChangedByAccountId" TEXT,
ADD COLUMN     "directContactChangedByUserId" TEXT;

-- Back-fill: every current (not removed) youth roster row starts as AGREED. No actor is recorded (null), so it reads as a default, not a family choice.
-- A family can still switch it off on /account/profile. Rows that are removed, and non-youth rows, stay NULL.
UPDATE "ClubRosterMember"
SET "directContact" = 'AGREED', "directContactChangedAt" = NOW()
WHERE "attendeeType" = 'YOUTH' AND "status" <> 'REMOVED' AND "directContact" IS NULL;
