-- Attendee groups (#89): a soft "would like to be with" preference, and a waiting list per group.
ALTER TYPE "AttendeeGroupRuleKind" ADD VALUE 'WOULD_LIKE';

CREATE TABLE "AttendeeGroupWaitlistEntry" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "groupTypeId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "attendeeId" TEXT,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "addedByUserId" TEXT NOT NULL,
    "endedAt" TIMESTAMP(3),
    "endedByUserId" TEXT,
    "joined" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "AttendeeGroupWaitlistEntry_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AttendeeGroupWaitlistEntry_eventId_idx" ON "AttendeeGroupWaitlistEntry"("eventId");
CREATE INDEX "AttendeeGroupWaitlistEntry_groupId_idx" ON "AttendeeGroupWaitlistEntry"("groupId");
CREATE INDEX "AttendeeGroupWaitlistEntry_attendeeId_idx" ON "AttendeeGroupWaitlistEntry"("attendeeId");
-- One open place per person in a group's line.
CREATE UNIQUE INDEX "AttendeeGroupWaitlistEntry_one_open_key" ON "AttendeeGroupWaitlistEntry"("groupId", "personId") WHERE "endedAt" IS NULL;

ALTER TABLE "AttendeeGroupWaitlistEntry" ADD CONSTRAINT "AttendeeGroupWaitlistEntry_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AttendeeGroupWaitlistEntry" ADD CONSTRAINT "AttendeeGroupWaitlistEntry_groupId_groupTypeId_fkey" FOREIGN KEY ("groupId", "groupTypeId") REFERENCES "AttendeeGroup"("id", "groupTypeId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AttendeeGroupWaitlistEntry" ADD CONSTRAINT "AttendeeGroupWaitlistEntry_attendeeId_fkey" FOREIGN KEY ("attendeeId") REFERENCES "RegistrationAttendee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
