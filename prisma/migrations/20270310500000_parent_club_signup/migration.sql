ALTER TYPE "MessageTemplateKey" ADD VALUE 'PARENT_SIGNUP_RECEIVED';
ALTER TYPE "MessageTemplateKey" ADD VALUE 'PARENT_SIGNUP_DECLINED';
ALTER TYPE "MessageTemplateKey" ADD VALUE 'PARENT_SIGNUPS_HELD';

-- Parent sign-up for a club on an event, with director approval (#485).
CREATE TYPE "ClubParentSubmissionStatus" AS ENUM ('PENDING', 'APPROVED', 'DECLINED');
CREATE TYPE "ClubParentAnswerChannel" AS ENUM ('PARENT_LINK', 'INVITATION', 'STATUS_LINK');
CREATE TYPE "ClubParentInvitationStatus" AS ENUM ('INVITED', 'OPENED', 'COMPLETED', 'EXPIRED', 'REVOKED', 'SUPERSEDED');

CREATE TABLE "ClubParentIntake" (
  "id" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "tokenHash" TEXT,
  "sealedToken" TEXT,
  "sealedKey" TEXT,
  "updatedByAccountId" TEXT,
  "updatedByUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ClubParentIntake_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ClubParentSubmission" (
  "id" TEXT NOT NULL,
  "intakeId" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "status" "ClubParentSubmissionStatus" NOT NULL DEFAULT 'PENDING',
  "rosterMemberId" TEXT,
  "childFirstName" TEXT NOT NULL,
  "childLastName" TEXT NOT NULL,
  "sealedBirthDate" TEXT,
  "gender" "ClubRosterGender",
  "parentName" TEXT NOT NULL,
  "parentEmail" TEXT NOT NULL,
  "parentPhone" TEXT NOT NULL,
  "answers" JSONB NOT NULL DEFAULT '{}',
  "classOfferingIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "appliedClassOfferingIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "leftOutClassOfferingIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "invitationId" TEXT,
  "relationship" TEXT NOT NULL DEFAULT '',
  "channel" "ClubParentAnswerChannel" NOT NULL DEFAULT 'PARENT_LINK',
  "formVersionId" TEXT NOT NULL DEFAULT '',
  "answersSuppliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "addedToEvent" BOOLEAN NOT NULL DEFAULT false,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "statusTokenHash" TEXT,
  "statusMessageId" TEXT,
  "declineReason" TEXT NOT NULL DEFAULT '',
  "staffOverrideReason" TEXT NOT NULL DEFAULT '',
  "firstApprovedAt" TIMESTAMP(3),
  "decidedAt" TIMESTAMP(3),
  "decidedByAccountId" TEXT,
  "decidedByUserId" TEXT,
  "decidingAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ClubParentSubmission_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ClubParentInvitation" (
  "id" TEXT NOT NULL,
  "intakeId" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "rosterMemberId" TEXT NOT NULL,
  "status" "ClubParentInvitationStatus" NOT NULL DEFAULT 'INVITED',
  "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "openedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "closedAt" TIMESTAMP(3),
  "createdByAccountId" TEXT,
  "createdByUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ClubParentInvitation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClubParentInvitation_tokenHash_key" ON "ClubParentInvitation"("tokenHash");
CREATE INDEX "ClubParentInvitation_eventId_organizationId_idx" ON "ClubParentInvitation"("eventId", "organizationId");
CREATE INDEX "ClubParentInvitation_intakeId_idx" ON "ClubParentInvitation"("intakeId");
CREATE INDEX "ClubParentInvitation_rosterMemberId_idx" ON "ClubParentInvitation"("rosterMemberId");
CREATE UNIQUE INDEX "ClubParentSubmission_invitationId_key" ON "ClubParentSubmission"("invitationId");

ALTER TABLE "ClubParentInvitation" ADD CONSTRAINT "ClubParentInvitation_intakeId_fkey" FOREIGN KEY ("intakeId") REFERENCES "ClubParentIntake"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClubParentInvitation" ADD CONSTRAINT "ClubParentInvitation_rosterMemberId_fkey" FOREIGN KEY ("rosterMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX "ClubParentIntake_tokenHash_key" ON "ClubParentIntake"("tokenHash");
CREATE UNIQUE INDEX "ClubParentIntake_eventId_organizationId_key" ON "ClubParentIntake"("eventId", "organizationId");
CREATE INDEX "ClubParentIntake_organizationId_idx" ON "ClubParentIntake"("organizationId");
CREATE UNIQUE INDEX "ClubParentSubmission_statusTokenHash_key" ON "ClubParentSubmission"("statusTokenHash");
CREATE UNIQUE INDEX "ClubParentSubmission_statusMessageId_key" ON "ClubParentSubmission"("statusMessageId");
CREATE INDEX "ClubParentSubmission_eventId_organizationId_status_idx" ON "ClubParentSubmission"("eventId", "organizationId", "status");
CREATE INDEX "ClubParentSubmission_rosterMemberId_idx" ON "ClubParentSubmission"("rosterMemberId");

ALTER TABLE "ClubParentIntake" ADD CONSTRAINT "ClubParentIntake_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClubParentIntake" ADD CONSTRAINT "ClubParentIntake_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClubParentSubmission" ADD CONSTRAINT "ClubParentSubmission_intakeId_fkey" FOREIGN KEY ("intakeId") REFERENCES "ClubParentIntake"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClubParentSubmission" ADD CONSTRAINT "ClubParentSubmission_rosterMemberId_fkey" FOREIGN KEY ("rosterMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;
