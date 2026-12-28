-- CreateEnum
CREATE TYPE "CommunityPointKind" AS ENUM ('ATTENDED', 'FIRST_POST', 'FIRST_REPLY', 'FIRST_POLL_VOTE', 'PHOTO_SHARED');

-- AlterTable
ALTER TABLE "AttendeeAccount" ADD COLUMN     "communityPointsErasedAt" TIMESTAMP(3),
ADD COLUMN     "showBadgesToMembers" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "CommunityPointAward" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "kind" "CommunityPointKind" NOT NULL,
    "earnedAt" TIMESTAMP(3) NOT NULL,
    "sourceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunityPointAward_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CommunityPointAward_eventId_idx" ON "CommunityPointAward"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityPointAward_accountId_eventId_kind_key" ON "CommunityPointAward"("accountId", "eventId", "kind");

-- AddForeignKey
ALTER TABLE "CommunityPointAward" ADD CONSTRAINT "CommunityPointAward_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityPointAward" ADD CONSTRAINT "CommunityPointAward_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

