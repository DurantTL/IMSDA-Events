-- One-club opt-out for club messages (#2085). Additive: a CLUB opt-out scope, and an optional club on an opt-out row and
-- on an unsubscribe link. Existing rows and links keep their meaning (no club). Applying it in production is a human step.

-- AlterEnum
ALTER TYPE "EmailAnnouncementOptOutScope" ADD VALUE 'CLUB';

-- AlterTable
ALTER TABLE "EmailAnnouncementOptOut" ADD COLUMN "organizationId" TEXT;

-- AlterTable
ALTER TABLE "EmailUnsubscribeToken" ADD COLUMN "organizationId" TEXT;

-- CreateIndex
CREATE INDEX "EmailAnnouncementOptOut_organizationId_idx" ON "EmailAnnouncementOptOut"("organizationId");

-- CreateIndex
CREATE INDEX "EmailUnsubscribeToken_organizationId_idx" ON "EmailUnsubscribeToken"("organizationId");

-- AddForeignKey
ALTER TABLE "EmailAnnouncementOptOut" ADD CONSTRAINT "EmailAnnouncementOptOut_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailUnsubscribeToken" ADD CONSTRAINT "EmailUnsubscribeToken_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
