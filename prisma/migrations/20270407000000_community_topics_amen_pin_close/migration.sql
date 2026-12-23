-- Attendee community: post topics, Amen reactions, pinned posts and a closing period. Additive; existing posts are General.
CREATE TYPE "CommunityPostTopic" AS ENUM ('GENERAL', 'QUESTIONS', 'RIDES', 'PRAYER');

ALTER TABLE "EventCommunitySettings" ADD COLUMN "closeAfterDays" INTEGER NOT NULL DEFAULT 30;

ALTER TABLE "CommunityPost" ADD COLUMN "topic" "CommunityPostTopic" NOT NULL DEFAULT 'GENERAL';
ALTER TABLE "CommunityPost" ADD COLUMN "pinnedAt" TIMESTAMP(3);

CREATE INDEX "CommunityPost_eventId_parentId_topic_createdAt_idx" ON "CommunityPost"("eventId", "parentId", "topic", "createdAt");

CREATE TABLE "CommunityReaction" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunityReaction_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CommunityReaction_postId_accountId_key" ON "CommunityReaction"("postId", "accountId");
CREATE INDEX "CommunityReaction_accountId_idx" ON "CommunityReaction"("accountId");

ALTER TABLE "CommunityReaction" ADD CONSTRAINT "CommunityReaction_postId_fkey" FOREIGN KEY ("postId") REFERENCES "CommunityPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CommunityReaction" ADD CONSTRAINT "CommunityReaction_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
