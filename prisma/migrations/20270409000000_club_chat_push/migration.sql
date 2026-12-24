-- Web push notifications for club groups. Off by default; additive only.
-- CreateEnum
CREATE TYPE "ClubChatNotify" AS ENUM ('ALL', 'ANNOUNCEMENTS', 'OFF');

-- AlterTable
ALTER TABLE "PlatformSettings" ADD COLUMN     "clubChatPushEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "clubChatPushSetAt" TIMESTAMP(3),
ADD COLUMN     "clubChatPushSetByUserId" TEXT,
ADD COLUMN     "clubChatPushPublicKey" TEXT,
ADD COLUMN     "sealedClubChatPushPrivateKey" TEXT;

-- AlterTable
ALTER TABLE "ClubChatMembership" ADD COLUMN     "notify" "ClubChatNotify" NOT NULL DEFAULT 'ANNOUNCEMENTS',
ADD COLUMN     "lastAlertAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ClubChatPushSubscription" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubChatPushSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClubChatPushSubscription_endpoint_key" ON "ClubChatPushSubscription"("endpoint");

-- CreateIndex
CREATE INDEX "ClubChatPushSubscription_accountId_idx" ON "ClubChatPushSubscription"("accountId");

-- CreateIndex
CREATE INDEX "ClubChatPushSubscription_sessionId_idx" ON "ClubChatPushSubscription"("sessionId");

-- AddForeignKey
ALTER TABLE "ClubChatPushSubscription" ADD CONSTRAINT "ClubChatPushSubscription_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubChatPushSubscription" ADD CONSTRAINT "ClubChatPushSubscription_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AttendeeSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
