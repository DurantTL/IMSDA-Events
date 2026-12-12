-- Club form deletion requests: a director asks, with a reason, to delete a filled form that holds health answers; a Clubs
-- Administrator or system administrator approves or declines. Additive only: one enum and one table, no row changed.
-- Applying it in production is a human step.

-- CreateEnum
CREATE TYPE "ClubFormDeletionRequestStatus" AS ENUM ('REQUESTED', 'APPROVED', 'DECLINED', 'CANCELLED');

-- CreateTable
CREATE TABLE "ClubFormDeletionRequest" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "submissionId" TEXT,
    "templateKey" TEXT NOT NULL,
    "status" "ClubFormDeletionRequestStatus" NOT NULL DEFAULT 'REQUESTED',
    "reason" TEXT NOT NULL,
    "requestedByAccountId" TEXT,
    "requestedByUserId" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubFormDeletionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClubFormDeletionRequest_status_requestedAt_idx" ON "ClubFormDeletionRequest"("status", "requestedAt");

-- CreateIndex
CREATE INDEX "ClubFormDeletionRequest_organizationId_status_idx" ON "ClubFormDeletionRequest"("organizationId", "status");

-- CreateIndex
CREATE INDEX "ClubFormDeletionRequest_submissionId_idx" ON "ClubFormDeletionRequest"("submissionId");

-- AddForeignKey
ALTER TABLE "ClubFormDeletionRequest" ADD CONSTRAINT "ClubFormDeletionRequest_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubFormDeletionRequest" ADD CONSTRAINT "ClubFormDeletionRequest_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "ClubFormSubmission"("id") ON DELETE SET NULL ON UPDATE CASCADE;

