-- Event website settings (#2288): off by default, one row per event.
CREATE TABLE "EventWebsite" (
    "eventId" TEXT NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "menu" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventWebsite_pkey" PRIMARY KEY ("eventId")
);

ALTER TABLE "EventWebsite" ADD CONSTRAINT "EventWebsite_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
