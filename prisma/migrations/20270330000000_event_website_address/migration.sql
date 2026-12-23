-- Event websites on their own addresses (#2330). Additive only.
CREATE TABLE "EventWebsiteAddress" (
    "eventId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "useForLinks" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventWebsiteAddress_pkey" PRIMARY KEY ("eventId")
);

CREATE UNIQUE INDEX "EventWebsiteAddress_address_key" ON "EventWebsiteAddress"("address");

ALTER TABLE "EventWebsiteAddress" ADD CONSTRAINT "EventWebsiteAddress_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
