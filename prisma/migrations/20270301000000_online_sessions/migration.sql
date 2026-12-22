-- Online sessions (#86): an optional per-event module. Join, host and recording links are sealed with the personal-data key;
-- only the host name is kept in the clear, for staff to recognise a saved link.
CREATE TYPE "OnlineEventFormat" AS ENUM ('ONLINE', 'HYBRID');

CREATE TABLE "OnlineEventSettings" (
    "eventId" TEXT NOT NULL,
    "format" "OnlineEventFormat" NOT NULL DEFAULT 'HYBRID',
    "fallbackInstructions" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OnlineEventSettings_pkey" PRIMARY KEY ("eventId")
);

CREATE TABLE "OnlineSession" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "opensMinutesBefore" INTEGER NOT NULL DEFAULT 30,
    "closesMinutesAfter" INTEGER NOT NULL DEFAULT 30,
    "sealedJoinUrl" TEXT,
    "joinUrlHint" TEXT,
    "sealedHostUrl" TEXT,
    "hostUrlHint" TEXT,
    "sealedRecordingUrl" TEXT,
    "recordingUrlHint" TEXT,
    "recordingAvailableUntil" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OnlineSession_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OnlineSession_ends_after_start" CHECK ("endsAt" > "startsAt"),
    CONSTRAINT "OnlineSession_opens_minutes" CHECK ("opensMinutesBefore" BETWEEN 0 AND 1440),
    CONSTRAINT "OnlineSession_closes_minutes" CHECK ("closesMinutesAfter" BETWEEN 0 AND 1440),
    CONSTRAINT "OnlineSession_recording_has_end_date" CHECK ("sealedRecordingUrl" IS NULL OR "recordingAvailableUntil" IS NOT NULL)
);

CREATE INDEX "OnlineSession_eventId_startsAt_idx" ON "OnlineSession"("eventId", "startsAt");

ALTER TABLE "OnlineEventSettings" ADD CONSTRAINT "OnlineEventSettings_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OnlineSession" ADD CONSTRAINT "OnlineSession_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
