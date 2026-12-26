-- A club's choice to show its meetings on the public club finder (#1999). ADDITIVE ONLY: one new table. No row means
-- off, so no existing club shows anything until its director or deputy turns it on.
CREATE TABLE "ClubCalendarPublicListing" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "updatedByAccountId" TEXT,
    "updatedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubCalendarPublicListing_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClubCalendarPublicListing_organizationId_key" ON "ClubCalendarPublicListing"("organizationId");

ALTER TABLE "ClubCalendarPublicListing" ADD CONSTRAINT "ClubCalendarPublicListing_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
