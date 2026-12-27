-- Names and honors of a club's former members. New, empty table; nothing existing changes.
CREATE TABLE "ClubHonorArchiveEntry" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "honorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubHonorArchiveEntry_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClubHonorArchiveEntry_organizationId_nameKey_honorId_key" ON "ClubHonorArchiveEntry"("organizationId", "nameKey", "honorId");

CREATE INDEX "ClubHonorArchiveEntry_honorId_idx" ON "ClubHonorArchiveEntry"("honorId");

ALTER TABLE "ClubHonorArchiveEntry" ADD CONSTRAINT "ClubHonorArchiveEntry_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClubHonorArchiveEntry" ADD CONSTRAINT "ClubHonorArchiveEntry_honorId_fkey" FOREIGN KEY ("honorId") REFERENCES "Honor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
