-- Constituency session check-in and quorum (#2047, slice 2). Additive only: one enum, six nullable columns, one table.
-- No existing row is changed. Applying it in production is a human step.

-- CreateEnum
CREATE TYPE "ConstituencyAttendanceMode" AS ENUM ('IN_PERSON', 'VIRTUAL');

-- AlterTable
ALTER TABLE "ConstituencyDelegate"
    ADD COLUMN "checkedInAt" TIMESTAMP(3),
    ADD COLUMN "checkedInByUserId" TEXT,
    ADD COLUMN "attendanceMode" "ConstituencyAttendanceMode",
    ADD COLUMN "clickerNumber" INTEGER,
    ADD COLUMN "standsInForId" TEXT;

-- CreateTable
CREATE TABLE "ConstituencySessionSettings" (
    "eventId" TEXT NOT NULL,
    "quorumPercent" INTEGER NOT NULL DEFAULT 51,
    "virtualAllowed" BOOLEAN NOT NULL DEFAULT false,
    "meetingOpenedAt" TIMESTAMP(3),
    "meetingOpenedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConstituencySessionSettings_pkey" PRIMARY KEY ("eventId")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConstituencyDelegate_eventId_clickerNumber_key" ON "ConstituencyDelegate"("eventId", "clickerNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ConstituencyDelegate_standsInForId_key" ON "ConstituencyDelegate"("standsInForId");

-- CreateIndex
CREATE INDEX "ConstituencyDelegate_eventId_checkedInAt_idx" ON "ConstituencyDelegate"("eventId", "checkedInAt");

-- AddForeignKey
ALTER TABLE "ConstituencyDelegate" ADD CONSTRAINT "ConstituencyDelegate_standsInForId_fkey" FOREIGN KEY ("standsInForId") REFERENCES "ConstituencyDelegate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConstituencySessionSettings" ADD CONSTRAINT "ConstituencySessionSettings_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
