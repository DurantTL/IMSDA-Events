-- Extra pages of an event website (#2312). Existing content sections stay on the event page (no page).
CREATE TABLE "EventWebsitePage" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventWebsitePage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EventWebsitePage_eventId_slug_key" ON "EventWebsitePage"("eventId", "slug");
CREATE INDEX "EventWebsitePage_eventId_position_idx" ON "EventWebsitePage"("eventId", "position");
ALTER TABLE "EventWebsitePage" ADD CONSTRAINT "EventWebsitePage_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EventContentSection" ADD COLUMN "pageId" TEXT;
CREATE INDEX "EventContentSection_pageId_idx" ON "EventContentSection"("pageId");
ALTER TABLE "EventContentSection" ADD CONSTRAINT "EventContentSection_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "EventWebsitePage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
