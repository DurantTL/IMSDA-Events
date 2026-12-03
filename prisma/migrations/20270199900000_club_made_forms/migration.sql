-- #2098: club-made forms. Additive only: new tables and one new enum value; no existing table or row changes.

-- CreateEnum
CREATE TYPE "ClubMadeFormStatus" AS ENUM ('DRAFT', 'OPEN', 'CLOSED');

-- AlterEnum
ALTER TYPE "MessageTemplateKey" ADD VALUE 'CLUB_MADE_FORM_LINK';

-- CreateTable
CREATE TABLE "ClubMadeForm" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clubYear" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "questions" JSONB NOT NULL DEFAULT '[]',
    "status" "ClubMadeFormStatus" NOT NULL DEFAULT 'DRAFT',
    "closedAt" TIMESTAMP(3),
    "createdByAccountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubMadeForm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubMadeFormLink" (
    "id" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clubYear" TEXT NOT NULL,
    "rosterMemberId" TEXT,
    "recipientEmail" TEXT NOT NULL,
    "status" "ClubFormLinkStatus" NOT NULL DEFAULT 'OPEN',
    "tokenHash" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "messageId" TEXT,
    "createdByAccountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubMadeFormLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubMadeFormReply" (
    "id" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "rosterMemberId" TEXT,
    "answers" JSONB NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "paidByAccountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubMadeFormReply_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClubMadeForm_organizationId_clubYear_status_idx" ON "ClubMadeForm"("organizationId", "clubYear", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ClubMadeFormLink_tokenHash_key" ON "ClubMadeFormLink"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "ClubMadeFormLink_messageId_key" ON "ClubMadeFormLink"("messageId");

-- CreateIndex
CREATE INDEX "ClubMadeFormLink_formId_status_idx" ON "ClubMadeFormLink"("formId", "status");

-- CreateIndex
CREATE INDEX "ClubMadeFormLink_organizationId_status_idx" ON "ClubMadeFormLink"("organizationId", "status");

-- CreateIndex
CREATE INDEX "ClubMadeFormLink_status_expiresAt_idx" ON "ClubMadeFormLink"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClubMadeFormReply_linkId_key" ON "ClubMadeFormReply"("linkId");

-- CreateIndex
CREATE INDEX "ClubMadeFormReply_formId_idx" ON "ClubMadeFormReply"("formId");

-- CreateIndex
CREATE INDEX "ClubMadeFormReply_organizationId_idx" ON "ClubMadeFormReply"("organizationId");

-- AddForeignKey
ALTER TABLE "ClubMadeForm" ADD CONSTRAINT "ClubMadeForm_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubMadeFormLink" ADD CONSTRAINT "ClubMadeFormLink_formId_fkey" FOREIGN KEY ("formId") REFERENCES "ClubMadeForm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubMadeFormLink" ADD CONSTRAINT "ClubMadeFormLink_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubMadeFormLink" ADD CONSTRAINT "ClubMadeFormLink_rosterMemberId_fkey" FOREIGN KEY ("rosterMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubMadeFormReply" ADD CONSTRAINT "ClubMadeFormReply_formId_fkey" FOREIGN KEY ("formId") REFERENCES "ClubMadeForm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubMadeFormReply" ADD CONSTRAINT "ClubMadeFormReply_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubMadeFormReply" ADD CONSTRAINT "ClubMadeFormReply_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "ClubMadeFormLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubMadeFormReply" ADD CONSTRAINT "ClubMadeFormReply_rosterMemberId_fkey" FOREIGN KEY ("rosterMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

