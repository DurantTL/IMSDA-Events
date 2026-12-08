-- Direct contact by the conference youth director (#1685): additive only. Existing rows stay NULL ("Not asked").
CREATE TYPE "ClubRosterDirectContact" AS ENUM ('AGREED', 'DECLINED', 'WITHDRAWN');

ALTER TABLE "ClubRosterMember"
ADD COLUMN     "directContact" "ClubRosterDirectContact",
ADD COLUMN     "directContactChangedAt" TIMESTAMP(3),
ADD COLUMN     "directContactChangedByAccountId" TEXT,
ADD COLUMN     "directContactChangedByUserId" TEXT;
