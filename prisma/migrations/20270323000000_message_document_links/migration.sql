-- Expiring private links for documents sent by email (#178).
ALTER TYPE "MessageFileDisposition" ADD VALUE IF NOT EXISTS 'LINK';

-- Null: the file is attached. A number: it is sent as a private link that expires after that many days.
ALTER TABLE "MessageFile" ADD COLUMN "linkExpiryDays" INTEGER;
ALTER TABLE "MessageFile" ADD COLUMN "versionNumber" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "MessageFile" ADD CONSTRAINT "MessageFile_linkExpiryDays_check" CHECK ("linkExpiryDays" IS NULL OR "linkExpiryDays" BETWEEN 1 AND 365);

-- Set on LINK rows only: the id the signed link is derived from (the link itself is never stored) and its end.
ALTER TABLE "MessageOutboxFile" ADD COLUMN "linkId" TEXT;
ALTER TABLE "MessageOutboxFile" ADD COLUMN "linkExpiresAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "MessageOutboxFile_linkId_key" ON "MessageOutboxFile"("linkId");

-- An upload is compared with the files registrants submitted through forms.
CREATE INDEX "FormUpload_checksum_idx" ON "FormUpload"("checksum");
