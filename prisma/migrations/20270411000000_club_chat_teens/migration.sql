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
