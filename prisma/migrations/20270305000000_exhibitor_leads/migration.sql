-- Exhibitor lead capture (#87): exhibitors, the account emails that may see their leads, and the contact cards adults chose to share.
CREATE TYPE "ExhibitorFollowUpStatus" AS ENUM ('NEW', 'CONTACTED', 'DONE');

CREATE TABLE "Exhibitor" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "boothToken" TEXT NOT NULL,
    "linkActive" BOOLEAN NOT NULL DEFAULT true,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Exhibitor_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ExhibitorContact" (
    "id" TEXT NOT NULL,
    "exhibitorId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExhibitorContact_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ExhibitorLead" (
    "id" TEXT NOT NULL,
    "exhibitorId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "attendeeAccountId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "sharedName" TEXT,
    "sharedEmail" TEXT,
    "sharedPhone" TEXT,
    "sharedChurch" TEXT,
    "consentedAt" TIMESTAMP(3) NOT NULL,
    "withdrawnAt" TIMESTAMP(3),
    "followUpStatus" "ExhibitorFollowUpStatus" NOT NULL DEFAULT 'NEW',
    "followUpNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ExhibitorLead_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Exhibitor_boothToken_key" ON "Exhibitor"("boothToken");
CREATE INDEX "Exhibitor_eventId_idx" ON "Exhibitor"("eventId");
CREATE UNIQUE INDEX "ExhibitorContact_exhibitorId_email_key" ON "ExhibitorContact"("exhibitorId", "email");
CREATE INDEX "ExhibitorContact_email_idx" ON "ExhibitorContact"("email");
CREATE UNIQUE INDEX "ExhibitorLead_exhibitorId_attendeeAccountId_key" ON "ExhibitorLead"("exhibitorId", "attendeeAccountId");
CREATE INDEX "ExhibitorLead_attendeeAccountId_idx" ON "ExhibitorLead"("attendeeAccountId");
CREATE INDEX "ExhibitorLead_personId_idx" ON "ExhibitorLead"("personId");
CREATE INDEX "ExhibitorLead_eventId_idx" ON "ExhibitorLead"("eventId");

ALTER TABLE "Exhibitor" ADD CONSTRAINT "Exhibitor_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExhibitorContact" ADD CONSTRAINT "ExhibitorContact_exhibitorId_fkey" FOREIGN KEY ("exhibitorId") REFERENCES "Exhibitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExhibitorLead" ADD CONSTRAINT "ExhibitorLead_exhibitorId_fkey" FOREIGN KEY ("exhibitorId") REFERENCES "Exhibitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExhibitorLead" ADD CONSTRAINT "ExhibitorLead_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExhibitorLead" ADD CONSTRAINT "ExhibitorLead_attendeeAccountId_fkey" FOREIGN KEY ("attendeeAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExhibitorLead" ADD CONSTRAINT "ExhibitorLead_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE CASCADE ON UPDATE CASCADE;
