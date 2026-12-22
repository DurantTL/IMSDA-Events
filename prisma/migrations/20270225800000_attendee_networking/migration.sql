-- Attendee networking (#87): opt-in profiles, staff-listed meeting spots, meeting requests, blocks and reports.
-- CreateEnum
CREATE TYPE "NetworkingMeetingStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED');

-- CreateTable
CREATE TABLE "NetworkingProfile" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "attendeeAccountId" TEXT NOT NULL,
    "personId" TEXT,
    "displayName" TEXT NOT NULL DEFAULT '',
    "headline" TEXT NOT NULL DEFAULT '',
    "interests" TEXT NOT NULL DEFAULT '',
    "church" TEXT NOT NULL DEFAULT '',
    "withdrawnAt" TIMESTAMP(3),
    "removedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NetworkingProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NetworkingSpot" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NetworkingSpot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NetworkingMeeting" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "requesterAccountId" TEXT NOT NULL,
    "inviteeAccountId" TEXT NOT NULL,
    "requesterName" TEXT NOT NULL DEFAULT '',
    "inviteeName" TEXT NOT NULL DEFAULT '',
    "spotId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "status" "NetworkingMeetingStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NetworkingMeeting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NetworkingBlock" (
    "id" TEXT NOT NULL,
    "eventId" TEXT,
    "blockerAccountId" TEXT NOT NULL,
    "blockedAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NetworkingBlock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NetworkingReport" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "reporterAccountId" TEXT NOT NULL,
    "reportedAccountId" TEXT NOT NULL,
    "reportedPersonId" TEXT NOT NULL,
    "reporterName" TEXT NOT NULL,
    "reportedName" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NetworkingReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NetworkingProfile_attendeeAccountId_idx" ON "NetworkingProfile"("attendeeAccountId");

-- CreateIndex
CREATE INDEX "NetworkingProfile_personId_idx" ON "NetworkingProfile"("personId");

-- CreateIndex
CREATE UNIQUE INDEX "NetworkingProfile_eventId_attendeeAccountId_key" ON "NetworkingProfile"("eventId", "attendeeAccountId");

-- CreateIndex
CREATE INDEX "NetworkingSpot_eventId_idx" ON "NetworkingSpot"("eventId");

-- CreateIndex
CREATE INDEX "NetworkingMeeting_eventId_status_idx" ON "NetworkingMeeting"("eventId", "status");

-- CreateIndex
CREATE INDEX "NetworkingMeeting_requesterAccountId_status_idx" ON "NetworkingMeeting"("requesterAccountId", "status");

-- CreateIndex
CREATE INDEX "NetworkingMeeting_inviteeAccountId_status_idx" ON "NetworkingMeeting"("inviteeAccountId", "status");

-- CreateIndex
CREATE INDEX "NetworkingMeeting_spotId_idx" ON "NetworkingMeeting"("spotId");

-- CreateIndex
CREATE INDEX "NetworkingBlock_blockedAccountId_idx" ON "NetworkingBlock"("blockedAccountId");

-- CreateIndex
CREATE INDEX "NetworkingBlock_eventId_idx" ON "NetworkingBlock"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "NetworkingBlock_blockerAccountId_blockedAccountId_key" ON "NetworkingBlock"("blockerAccountId", "blockedAccountId");

-- CreateIndex
CREATE INDEX "NetworkingReport_eventId_resolvedAt_idx" ON "NetworkingReport"("eventId", "resolvedAt");

-- CreateIndex
CREATE INDEX "NetworkingReport_reporterAccountId_idx" ON "NetworkingReport"("reporterAccountId");

-- CreateIndex
CREATE INDEX "NetworkingReport_reportedAccountId_idx" ON "NetworkingReport"("reportedAccountId");

-- AddForeignKey
ALTER TABLE "NetworkingProfile" ADD CONSTRAINT "NetworkingProfile_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkingProfile" ADD CONSTRAINT "NetworkingProfile_attendeeAccountId_fkey" FOREIGN KEY ("attendeeAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkingProfile" ADD CONSTRAINT "NetworkingProfile_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkingSpot" ADD CONSTRAINT "NetworkingSpot_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkingMeeting" ADD CONSTRAINT "NetworkingMeeting_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkingMeeting" ADD CONSTRAINT "NetworkingMeeting_requesterAccountId_fkey" FOREIGN KEY ("requesterAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkingMeeting" ADD CONSTRAINT "NetworkingMeeting_inviteeAccountId_fkey" FOREIGN KEY ("inviteeAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkingMeeting" ADD CONSTRAINT "NetworkingMeeting_spotId_fkey" FOREIGN KEY ("spotId") REFERENCES "NetworkingSpot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkingBlock" ADD CONSTRAINT "NetworkingBlock_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkingBlock" ADD CONSTRAINT "NetworkingBlock_blockerAccountId_fkey" FOREIGN KEY ("blockerAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkingBlock" ADD CONSTRAINT "NetworkingBlock_blockedAccountId_fkey" FOREIGN KEY ("blockedAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkingReport" ADD CONSTRAINT "NetworkingReport_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkingReport" ADD CONSTRAINT "NetworkingReport_reporterAccountId_fkey" FOREIGN KEY ("reporterAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NetworkingReport" ADD CONSTRAINT "NetworkingReport_reportedAccountId_fkey" FOREIGN KEY ("reportedAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

