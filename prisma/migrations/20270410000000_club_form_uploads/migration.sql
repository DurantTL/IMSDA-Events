-- Files on conference club forms (#2361). Additive: one new table.
CREATE TABLE "ClubFormUpload" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT,
    "organizationId" TEXT NOT NULL,
    "clubYear" TEXT NOT NULL,
    "fieldKey" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "personIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "uploadedByAccountId" TEXT,
    "uploadedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubFormUpload_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClubFormUpload_storageKey_key" ON "ClubFormUpload"("storageKey");
CREATE INDEX "ClubFormUpload_submissionId_fieldKey_idx" ON "ClubFormUpload"("submissionId", "fieldKey");
CREATE INDEX "ClubFormUpload_organizationId_idx" ON "ClubFormUpload"("organizationId");
CREATE INDEX "ClubFormUpload_clubYear_idx" ON "ClubFormUpload"("clubYear");

ALTER TABLE "ClubFormUpload" ADD CONSTRAINT "ClubFormUpload_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "ClubFormSubmission"("id") ON DELETE SET NULL ON UPDATE CASCADE;
