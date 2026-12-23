-- Sessions and their times (#207, first slice). Staff only: nothing enrolls and nothing is public.
CREATE TABLE "EventSession" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "instructions" TEXT NOT NULL DEFAULT '',
    "isVisible" BOOLEAN NOT NULL DEFAULT false,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EventSession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EventSessionOccurrence" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "startsAtLocal" VARCHAR(16) NOT NULL,
    "endsAtLocal" VARCHAR(16) NOT NULL,
    "locationText" TEXT NOT NULL DEFAULT '',
    "leaderName" TEXT NOT NULL DEFAULT '',
    "capacity" INTEGER,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EventSessionOccurrence_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EventSessionAttendeeType" (
    "sessionId" TEXT NOT NULL,
    "attendeeTypeId" TEXT NOT NULL,
    CONSTRAINT "EventSessionAttendeeType_pkey" PRIMARY KEY ("sessionId", "attendeeTypeId")
);

ALTER TABLE "EventSessionOccurrence" ADD CONSTRAINT "EventSessionOccurrence_capacity_check" CHECK ("capacity" IS NULL OR "capacity" > 0);
-- Both are event-local "YYYY-MM-DDTHH:mm", so text order is time order.
ALTER TABLE "EventSessionOccurrence" ADD CONSTRAINT "EventSessionOccurrence_times_check" CHECK ("endsAtLocal" > "startsAtLocal");

CREATE UNIQUE INDEX "EventSession_id_eventId_key" ON "EventSession"("id", "eventId");
CREATE INDEX "EventSession_eventId_idx" ON "EventSession"("eventId");
CREATE INDEX "EventSessionOccurrence_eventId_startsAtLocal_idx" ON "EventSessionOccurrence"("eventId", "startsAtLocal");
CREATE INDEX "EventSessionOccurrence_sessionId_idx" ON "EventSessionOccurrence"("sessionId");
CREATE INDEX "EventSessionAttendeeType_attendeeTypeId_idx" ON "EventSessionAttendeeType"("attendeeTypeId");

ALTER TABLE "EventSession" ADD CONSTRAINT "EventSession_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventSessionOccurrence" ADD CONSTRAINT "EventSessionOccurrence_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventSessionOccurrence" ADD CONSTRAINT "EventSessionOccurrence_sessionId_eventId_fkey" FOREIGN KEY ("sessionId", "eventId") REFERENCES "EventSession"("id", "eventId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventSessionAttendeeType" ADD CONSTRAINT "EventSessionAttendeeType_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "EventSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventSessionAttendeeType" ADD CONSTRAINT "EventSessionAttendeeType_attendeeTypeId_fkey" FOREIGN KEY ("attendeeTypeId") REFERENCES "EventAttendeeType"("id") ON DELETE CASCADE ON UPDATE CASCADE;
