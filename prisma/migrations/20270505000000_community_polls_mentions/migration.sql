-- AlterEnum
ALTER TYPE "CommunityNotificationKind" ADD VALUE 'MENTION';

-- AlterTable
ALTER TABLE "CommunityPost" ADD COLUMN     "mentionNoticeCount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "CommunityPollOption" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "text" TEXT NOT NULL,

    CONSTRAINT "CommunityPollOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityPollVote" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "optionId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunityPollVote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityMention" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunityMention_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CommunityPollOption_postId_position_key" ON "CommunityPollOption"("postId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityPollOption_id_postId_key" ON "CommunityPollOption"("id", "postId");

-- CreateIndex
CREATE INDEX "CommunityPollVote_optionId_idx" ON "CommunityPollVote"("optionId");

-- CreateIndex
CREATE INDEX "CommunityPollVote_accountId_idx" ON "CommunityPollVote"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityPollVote_postId_accountId_key" ON "CommunityPollVote"("postId", "accountId");

-- CreateIndex
CREATE INDEX "CommunityMention_accountId_idx" ON "CommunityMention"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityMention_postId_accountId_key" ON "CommunityMention"("postId", "accountId");

-- AddForeignKey
ALTER TABLE "CommunityPollOption" ADD CONSTRAINT "CommunityPollOption_postId_fkey" FOREIGN KEY ("postId") REFERENCES "CommunityPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityPollVote" ADD CONSTRAINT "CommunityPollVote_postId_fkey" FOREIGN KEY ("postId") REFERENCES "CommunityPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityPollVote" ADD CONSTRAINT "CommunityPollVote_optionId_postId_fkey" FOREIGN KEY ("optionId", "postId") REFERENCES "CommunityPollOption"("id", "postId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityPollVote" ADD CONSTRAINT "CommunityPollVote_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityMention" ADD CONSTRAINT "CommunityMention_postId_fkey" FOREIGN KEY ("postId") REFERENCES "CommunityPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityMention" ADD CONSTRAINT "CommunityMention_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

