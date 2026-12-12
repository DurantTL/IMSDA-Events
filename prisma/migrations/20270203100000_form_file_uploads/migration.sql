-- Permissioned form file uploads (#151). Off by default: a field has no upload until a setting row is enabled.
CREATE TABLE "FormUploadFieldSetting" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "registrationFormId" TEXT NOT NULL,
    "fieldKey" TEXT NOT NULL,
    "fieldLabel" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "purpose" TEXT NOT NULL,
    "retentionRule" TEXT NOT NULL DEFAULT 'SAME_YEAR',
    "authorizedRoles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowedTypes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "maxBytes" INTEGER NOT NULL,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FormUploadFieldSetting_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FormUpload" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "registrationFormId" TEXT NOT NULL,
    "fieldKey" TEXT NOT NULL,
    "registrationId" TEXT,
    "purpose" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "retentionYear" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "heldAt" TIMESTAMP(3),
    "uploadedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FormUpload_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FormUploadFieldSetting_registrationFormId_fieldKey_key" ON "FormUploadFieldSetting"("registrationFormId", "fieldKey");
CREATE INDEX "FormUploadFieldSetting_eventId_idx" ON "FormUploadFieldSetting"("eventId");
CREATE UNIQUE INDEX "FormUpload_storageKey_key" ON "FormUpload"("storageKey");
CREATE INDEX "FormUpload_expiresAt_idx" ON "FormUpload"("expiresAt");
CREATE INDEX "FormUpload_eventId_createdAt_idx" ON "FormUpload"("eventId", "createdAt");

ALTER TABLE "FormUploadFieldSetting" ADD CONSTRAINT "FormUploadFieldSetting_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FormUploadFieldSetting" ADD CONSTRAINT "FormUploadFieldSetting_registrationFormId_fkey" FOREIGN KEY ("registrationFormId") REFERENCES "RegistrationForm"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FormUpload" ADD CONSTRAINT "FormUpload_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
