-- A community post may carry one event photo (#314). The post outlives a deleted photo.
ALTER TABLE "CommunityPost" ADD COLUMN "photoId" TEXT;

CREATE UNIQUE INDEX "CommunityPost_photoId_key" ON "CommunityPost"("photoId");

ALTER TABLE "CommunityPost" ADD CONSTRAINT "CommunityPost_photoId_fkey"
  FOREIGN KEY ("photoId") REFERENCES "EventPhoto"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Community posts are kept one year after their event. Events still on the old 30-day default move with it.
ALTER TABLE "EventCommunitySettings" ALTER COLUMN "retentionDays" SET DEFAULT 365;
UPDATE "EventCommunitySettings" SET "retentionDays" = 365 WHERE "retentionDays" = 30;
