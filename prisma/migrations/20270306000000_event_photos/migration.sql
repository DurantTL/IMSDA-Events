-- CreateEnum
CREATE TYPE "EventPhotoChildren" AS ENUM ('NONE', 'OWN_ONLY', 'OTHERS');

-- CreateEnum
CREATE TYPE "EventPhotoStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "EventPhotoTakedownReason" AS ENUM ('CHILD', 'PRIVACY', 'COPYRIGHT', 'OTHER');

-- CreateEnum
CREATE TYPE "EventPhotoTakedownStatus" AS ENUM ('OPEN', 'DISMISSED');

-- CreateTable
CREATE TABLE "EventPhoto" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "uploaderAccountId" TEXT,
    "uploaderRegistrationIds" TEXT[],
    "childrenShown" "EventPhotoChildren" NOT NULL,
    "caption" TEXT NOT NULL DEFAULT '',
    "status" "EventPhotoStatus" NOT NULL DEFAULT 'PENDING',
    "storageKey" TEXT,
    "thumbStorageKey" TEXT,
    "byteSize" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "adultConfirmedAt" TIMESTAMP(3) NOT NULL,
    "permissionWordingVersion" INTEGER,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "childrenConfirmedAt" TIMESTAMP(3),
    "recheckRequiredAt" TIMESTAMP(3),
    "removalRequiredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventPhotoTakedown" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "photoId" TEXT NOT NULL,
    "reporterAccountId" TEXT,
    "reason" "EventPhotoTakedownReason" NOT NULL,
    "detail" TEXT,
    "status" "EventPhotoTakedownStatus" NOT NULL DEFAULT 'OPEN',
    "resolvedByUserId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventPhotoTakedown_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventPhotoConsent" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "attendeeId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "granted" BOOLEAN NOT NULL,
    "wordingVersion" INTEGER NOT NULL,
    "answeredByAccountId" TEXT,
    "registrationEnded" BOOLEAN NOT NULL DEFAULT false,
    "answeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventPhotoConsent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EventPhoto_eventId_status_createdAt_idx" ON "EventPhoto"("eventId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "EventPhoto_uploaderAccountId_eventId_idx" ON "EventPhoto"("uploaderAccountId", "eventId");

-- CreateIndex
CREATE INDEX "EventPhotoTakedown_eventId_status_createdAt_idx" ON "EventPhotoTakedown"("eventId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "EventPhotoTakedown_photoId_reporterAccountId_idx" ON "EventPhotoTakedown"("photoId", "reporterAccountId");

-- CreateIndex
CREATE INDEX "EventPhotoConsent_eventId_attendeeId_answeredAt_idx" ON "EventPhotoConsent"("eventId", "attendeeId", "answeredAt");

-- CreateIndex
CREATE INDEX "EventPhotoConsent_registrationId_idx" ON "EventPhotoConsent"("registrationId");

-- AddForeignKey
ALTER TABLE "EventPhoto" ADD CONSTRAINT "EventPhoto_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventPhoto" ADD CONSTRAINT "EventPhoto_uploaderAccountId_fkey" FOREIGN KEY ("uploaderAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventPhoto" ADD CONSTRAINT "EventPhoto_decidedByUserId_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventPhotoTakedown" ADD CONSTRAINT "EventPhotoTakedown_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventPhotoTakedown" ADD CONSTRAINT "EventPhotoTakedown_photoId_fkey" FOREIGN KEY ("photoId") REFERENCES "EventPhoto"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventPhotoTakedown" ADD CONSTRAINT "EventPhotoTakedown_reporterAccountId_fkey" FOREIGN KEY ("reporterAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventPhotoTakedown" ADD CONSTRAINT "EventPhotoTakedown_resolvedByUserId_fkey" FOREIGN KEY ("resolvedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventPhotoConsent" ADD CONSTRAINT "EventPhotoConsent_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A permission answer is history: a new answer is a new row, never a change to an old one. Deleting is left to the
-- event's own removal (the rows cascade with it).
CREATE OR REPLACE FUNCTION "EventPhotoConsent_refuse_update"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'EventPhotoConsent rows are append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "EventPhotoConsent_append_only"
  BEFORE UPDATE ON "EventPhotoConsent"
  FOR EACH ROW EXECUTE FUNCTION "EventPhotoConsent_refuse_update"();
