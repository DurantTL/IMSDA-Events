-- Standing club group chat for adults. Off by default: nothing changes until a system administrator turns it on.
-- CreateEnum
CREATE TYPE "ClubChatMemberRole" AS ENUM ('MEMBER', 'ADMIN');

-- CreateEnum
CREATE TYPE "ClubChatRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'DECLINED');

-- AlterTable
ALTER TABLE "PlatformSettings" ADD COLUMN     "clubChatEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "clubChatSetAt" TIMESTAMP(3),
ADD COLUMN     "clubChatSetByUserId" TEXT,
ADD COLUMN     "clubChatAppealText" TEXT;

-- CreateTable
CREATE TABLE "ClubChatGroup" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "ministry" "ClubKind" NOT NULL DEFAULT 'PATHFINDER',
    "announcementsOnly" BOOLEAN NOT NULL DEFAULT false,
    "closedAt" TIMESTAMP(3),
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubChatGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubChatMembership" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "accountEmail" TEXT NOT NULL,
    "role" "ClubChatMemberRole" NOT NULL DEFAULT 'MEMBER',
    "addedByUserId" TEXT NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),
    "removedByUserId" TEXT,
    "leftAt" TIMESTAMP(3),
    "mutedAt" TIMESTAMP(3),
    "lastReadAt" TIMESTAMP(3),

    CONSTRAINT "ClubChatMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubChatMessage" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "authorAccountId" TEXT NOT NULL,
    "replyToId" TEXT,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),
    "hiddenAt" TIMESTAMP(3),
    "hiddenByUserId" TEXT,
    "pinnedAt" TIMESTAMP(3),

    CONSTRAINT "ClubChatMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubChatReaction" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "reaction" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubChatReaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubChatReport" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "reporterAccountId" TEXT NOT NULL,
    "reason" "CommunityReportReason" NOT NULL,
    "detail" TEXT,
    "status" "CommunityReportStatus" NOT NULL DEFAULT 'OPEN',
    "resolvedAt" TIMESTAMP(3),
    "resolvedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubChatReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubChatJoinRequest" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "status" "ClubChatRequestStatus" NOT NULL DEFAULT 'PENDING',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "decidedByUserId" TEXT,

    CONSTRAINT "ClubChatJoinRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubChatAgreement" (
    "version" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubChatAgreement_pkey" PRIMARY KEY ("version")
);

-- CreateTable
CREATE TABLE "ClubChatAgreementAcceptance" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubChatAgreementAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClubChatJoinRequest_groupId_accountId_key" ON "ClubChatJoinRequest"("groupId", "accountId");

-- CreateIndex
CREATE INDEX "ClubChatJoinRequest_accountId_idx" ON "ClubChatJoinRequest"("accountId");

-- CreateIndex
CREATE INDEX "ClubChatJoinRequest_status_requestedAt_idx" ON "ClubChatJoinRequest"("status", "requestedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClubChatAgreementAcceptance_accountId_version_key" ON "ClubChatAgreementAcceptance"("accountId", "version");

-- AddForeignKey
ALTER TABLE "ClubChatJoinRequest" ADD CONSTRAINT "ClubChatJoinRequest_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ClubChatGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubChatJoinRequest" ADD CONSTRAINT "ClubChatJoinRequest_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubChatAgreementAcceptance" ADD CONSTRAINT "ClubChatAgreementAcceptance_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "ClubChatMembership_accountId_idx" ON "ClubChatMembership"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "ClubChatMembership_groupId_accountId_key" ON "ClubChatMembership"("groupId", "accountId");

-- CreateIndex
CREATE INDEX "ClubChatMessage_groupId_createdAt_idx" ON "ClubChatMessage"("groupId", "createdAt");

-- CreateIndex
CREATE INDEX "ClubChatMessage_authorAccountId_idx" ON "ClubChatMessage"("authorAccountId");

-- CreateIndex
CREATE INDEX "ClubChatReaction_accountId_idx" ON "ClubChatReaction"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "ClubChatReaction_messageId_accountId_reaction_key" ON "ClubChatReaction"("messageId", "accountId", "reaction");

-- CreateIndex
CREATE INDEX "ClubChatReport_status_createdAt_idx" ON "ClubChatReport"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClubChatReport_messageId_reporterAccountId_key" ON "ClubChatReport"("messageId", "reporterAccountId");

-- AddForeignKey
ALTER TABLE "ClubChatMembership" ADD CONSTRAINT "ClubChatMembership_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ClubChatGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubChatMembership" ADD CONSTRAINT "ClubChatMembership_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubChatMessage" ADD CONSTRAINT "ClubChatMessage_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ClubChatGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubChatMessage" ADD CONSTRAINT "ClubChatMessage_authorAccountId_fkey" FOREIGN KEY ("authorAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubChatMessage" ADD CONSTRAINT "ClubChatMessage_replyToId_fkey" FOREIGN KEY ("replyToId") REFERENCES "ClubChatMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubChatReaction" ADD CONSTRAINT "ClubChatReaction_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "ClubChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubChatReaction" ADD CONSTRAINT "ClubChatReaction_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubChatReport" ADD CONSTRAINT "ClubChatReport_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "ClubChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubChatReport" ADD CONSTRAINT "ClubChatReport_reporterAccountId_fkey" FOREIGN KEY ("reporterAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

