-- Additive: church submission for the constituency session (#2047, slice 4). Two new tables and two enums, plus one nullable column on the
-- session settings (the leftover-members rule for the allotment, blank until the conference sets it). No existing row or value changes.

-- AlterTable
ALTER TABLE "ConstituencySessionSettings" ADD COLUMN "majorFractionFrom" INTEGER;

-- CreateEnum
CREATE TYPE "ConstituencySubmissionStatus" AS ENUM ('SUBMITTED', 'ACCEPTED', 'DECLINED');

-- CreateEnum
CREATE TYPE "ConstituencySubmissionResolution" AS ENUM ('ADDED', 'KEPT_LIST_ROW', 'UPDATED_LIST_ROW');

-- CreateTable
CREATE TABLE "ConstituencyChurch" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "churchName" TEXT NOT NULL,
    "normalizedChurch" TEXT NOT NULL,
    "organizationId" TEXT,
    "memberCount" INTEGER,
    "linkTokenHash" TEXT,
    "linkIssuedAt" TIMESTAMP(3),
    "linkExpiresAt" TIMESTAMP(3),
    "linkIssuedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConstituencyChurch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConstituencyChurchSubmission" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "churchId" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "delegateType" "ConstituencyDelegateType" NOT NULL,
    "email" TEXT,
    "status" "ConstituencySubmissionStatus" NOT NULL DEFAULT 'SUBMITTED',
    "resolution" "ConstituencySubmissionResolution",
    "delegateId" TEXT,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConstituencyChurchSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConstituencyChurch_linkTokenHash_key" ON "ConstituencyChurch"("linkTokenHash");

-- CreateIndex
CREATE INDEX "ConstituencyChurch_organizationId_idx" ON "ConstituencyChurch"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ConstituencyChurch_eventId_normalizedChurch_key" ON "ConstituencyChurch"("eventId", "normalizedChurch");

-- CreateIndex
CREATE INDEX "ConstituencyChurchSubmission_eventId_status_idx" ON "ConstituencyChurchSubmission"("eventId", "status");

-- CreateIndex
CREATE INDEX "ConstituencyChurchSubmission_churchId_status_idx" ON "ConstituencyChurchSubmission"("churchId", "status");

-- CreateIndex
CREATE INDEX "ConstituencyChurchSubmission_delegateId_idx" ON "ConstituencyChurchSubmission"("delegateId");

-- AddForeignKey
ALTER TABLE "ConstituencyChurch" ADD CONSTRAINT "ConstituencyChurch_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConstituencyChurch" ADD CONSTRAINT "ConstituencyChurch_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConstituencyChurchSubmission" ADD CONSTRAINT "ConstituencyChurchSubmission_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConstituencyChurchSubmission" ADD CONSTRAINT "ConstituencyChurchSubmission_churchId_fkey" FOREIGN KEY ("churchId") REFERENCES "ConstituencyChurch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConstituencyChurchSubmission" ADD CONSTRAINT "ConstituencyChurchSubmission_delegateId_fkey" FOREIGN KEY ("delegateId") REFERENCES "ConstituencyDelegate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

