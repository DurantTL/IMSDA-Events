-- Direct eAdventist sync (#246): church and school officers, and fetched lists waiting for a staff preview.
-- Additive: two new tables and two new types. An officer row grants no account and no permission.
CREATE TYPE "EadventistList" AS ENUM ('ORGANIZATIONS', 'OFFICERS');
CREATE TYPE "EadventistFetchStatus" AS ENUM ('REQUESTED', 'READY', 'SAVED', 'DISCARDED', 'FAILED');

CREATE TABLE "EadventistFetch" (
  "id" TEXT NOT NULL,
  "list" "EadventistList" NOT NULL,
  "status" "EadventistFetchStatus" NOT NULL DEFAULT 'REQUESTED',
  "requestedByUserId" TEXT NOT NULL,
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "payload" JSONB,
  "closedAt" TIMESTAMP(3),
  CONSTRAINT "EadventistFetch_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "EadventistFetch_list_requestedAt_idx" ON "EadventistFetch"("list", "requestedAt");

CREATE TABLE "OrganizationOfficer" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "position" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "email" TEXT,
  "mobile" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OrganizationOfficer_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OrganizationOfficer_organizationId_idx" ON "OrganizationOfficer"("organizationId");
ALTER TABLE "OrganizationOfficer" ADD CONSTRAINT "OrganizationOfficer_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
