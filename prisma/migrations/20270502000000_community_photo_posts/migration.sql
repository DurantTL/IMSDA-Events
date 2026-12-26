-- A community post may carry one event photo (#314). The post outlives a deleted photo.
ALTER TABLE "CommunityPost" ADD COLUMN "photoId" TEXT;
ALTER TABLE "CommunityPost" ADD COLUMN "photoExpiredAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "CommunityPost_photoId_key" ON "CommunityPost"("photoId");

ALTER TABLE "CommunityPost" ADD CONSTRAINT "CommunityPost_photoId_fkey"
  FOREIGN KEY ("photoId") REFERENCES "EventPhoto"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Community posts are kept one year after their event. Events that have not ended and are still on the old 30-day
-- default move with it; ended events keep what their attendees were told.
ALTER TABLE "EventCommunitySettings" ALTER COLUMN "retentionDays" SET DEFAULT 365;
UPDATE "EventCommunitySettings" AS settings SET "retentionDays" = 365
FROM "Event" AS event
WHERE event."id" = settings."eventId" AND settings."retentionDays" = 30
  AND event."endsAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC');
