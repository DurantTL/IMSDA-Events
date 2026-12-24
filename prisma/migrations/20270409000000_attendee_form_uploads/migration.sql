-- Per-person files on registration forms (#2361). Additive: existing rows stay registration-level files.
ALTER TABLE "FormUpload" ADD COLUMN "attendeeId" TEXT, ADD COLUMN "attendeePersonId" TEXT;

CREATE INDEX "FormUpload_registrationId_idx" ON "FormUpload"("registrationId");

CREATE INDEX "FormUpload_attendeePersonId_idx" ON "FormUpload"("attendeePersonId");
