-- One shared visiting club sign-up link per club event (#2292). Off by default; no usable link is stored.
CREATE TABLE "VisitingClubSharedLink" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VisitingClubSharedLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "VisitingClubSharedLink_eventId_key" ON "VisitingClubSharedLink"("eventId");

ALTER TABLE "VisitingClubSharedLink" ADD CONSTRAINT "VisitingClubSharedLink_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A request now comes from a one-person link or from the shared link, never both and never neither.
ALTER TABLE "VisitingClubRequest" ALTER COLUMN "inviteId" DROP NOT NULL;
ALTER TABLE "VisitingClubRequest" ADD COLUMN "sharedLinkId" TEXT;
ALTER TABLE "VisitingClubRequest" ADD CONSTRAINT "VisitingClubRequest_sharedLinkId_fkey" FOREIGN KEY ("sharedLinkId") REFERENCES "VisitingClubSharedLink"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "VisitingClubRequest" ADD CONSTRAINT "VisitingClubRequest_one_link_source" CHECK (("inviteId" IS NULL) <> ("sharedLinkId" IS NULL));
