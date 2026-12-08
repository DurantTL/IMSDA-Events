-- Constituency session delegate list (#2047, slice 1). Additive only: one enum and one table, no existing row is changed.
-- Applying it in production is a human step.

-- CreateEnum
CREATE TYPE "ConstituencyDelegateType" AS ENUM ('REGULAR', 'AT_LARGE', 'ALTERNATE', 'OBSERVER');

-- CreateTable
CREATE TABLE "ConstituencyDelegate" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "churchName" TEXT NOT NULL,
    "normalizedChurch" TEXT NOT NULL,
    "organizationId" TEXT,
    "area" TEXT NOT NULL DEFAULT '',
    "delegateType" "ConstituencyDelegateType" NOT NULL DEFAULT 'REGULAR',
    "email" TEXT,
    "alternateForId" TEXT,
    "importBatchId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConstituencyDelegate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConstituencyDelegate_eventId_email_key" ON "ConstituencyDelegate"("eventId", "email");

-- CreateIndex
CREATE INDEX "ConstituencyDelegate_eventId_normalizedChurch_idx" ON "ConstituencyDelegate"("eventId", "normalizedChurch");

-- CreateIndex
CREATE INDEX "ConstituencyDelegate_eventId_normalizedName_idx" ON "ConstituencyDelegate"("eventId", "normalizedName");

-- CreateIndex
CREATE INDEX "ConstituencyDelegate_eventId_delegateType_idx" ON "ConstituencyDelegate"("eventId", "delegateType");

-- CreateIndex
CREATE INDEX "ConstituencyDelegate_organizationId_idx" ON "ConstituencyDelegate"("organizationId");

-- AddForeignKey
ALTER TABLE "ConstituencyDelegate" ADD CONSTRAINT "ConstituencyDelegate_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConstituencyDelegate" ADD CONSTRAINT "ConstituencyDelegate_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConstituencyDelegate" ADD CONSTRAINT "ConstituencyDelegate_alternateForId_fkey" FOREIGN KEY ("alternateForId") REFERENCES "ConstituencyDelegate"("id") ON DELETE SET NULL ON UPDATE CASCADE;
