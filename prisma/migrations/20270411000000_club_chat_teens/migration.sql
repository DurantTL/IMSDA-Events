-- Teens in club groups (13 to 17, with a parent's permission). Everything here is off until switched on.
ALTER TABLE "PlatformSettings" ADD COLUMN     "clubChatTeensEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "clubChatTeensSetAt" TIMESTAMP(3),
ADD COLUMN     "clubChatTeensSetByUserId" TEXT;

ALTER TABLE "ClubChatGroup" ADD COLUMN     "teensAllowed" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "YouthAccount" ADD COLUMN     "chatPermissionAt" TIMESTAMP(3),
ADD COLUMN     "chatPermissionVersion" INTEGER,
ADD COLUMN     "chatPermissionWithdrawnAt" TIMESTAMP(3),
ADD COLUMN     "chatAgreementVersion" INTEGER,
ADD COLUMN     "chatAgreementAt" TIMESTAMP(3);

-- The first time someone joined a group: a teen, and the teen's parent, read from here.
ALTER TABLE "ClubChatMembership" ADD COLUMN     "firstAddedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "ClubChatMembership" SET "firstAddedAt" = "addedAt";

-- The parent's last delivered link, which keeps working while a newer one has not been delivered.
ALTER TABLE "YouthAccount" ADD COLUMN     "previousTokenHash" TEXT;
CREATE UNIQUE INDEX "YouthAccount_previousTokenHash_key" ON "YouthAccount"("previousTokenHash");

-- Set when a message is posted while the group shows the under-18 notice; only such messages reach teens and parents.
ALTER TABLE "ClubChatMessage" ADD COLUMN "minorsNoticed" BOOLEAN NOT NULL DEFAULT false;
