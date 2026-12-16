-- A club's private calendar feed link (#1999). Additive: one new table, nothing existing changes, and no club has a feed
-- until its director or deputy creates one. Only the hash of the link's token is stored. Applying it in production is a
-- human step.

-- CreateTable
CREATE TABLE "ClubCalendarFeedLink" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "createdByAccountId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubCalendarFeedLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClubCalendarFeedLink_organizationId_key" ON "ClubCalendarFeedLink"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ClubCalendarFeedLink_tokenHash_key" ON "ClubCalendarFeedLink"("tokenHash");

-- AddForeignKey
ALTER TABLE "ClubCalendarFeedLink" ADD CONSTRAINT "ClubCalendarFeedLink_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
