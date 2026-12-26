-- A community post may carry one event photo (#314). The post goes when the photo row is deleted.
ALTER TABLE "CommunityPost" ADD COLUMN "photoId" TEXT;

CREATE UNIQUE INDEX "CommunityPost_photoId_key" ON "CommunityPost"("photoId");

ALTER TABLE "CommunityPost" ADD CONSTRAINT "CommunityPost_photoId_fkey"
  FOREIGN KEY ("photoId") REFERENCES "EventPhoto"("id") ON DELETE CASCADE ON UPDATE CASCADE;
