-- TLT youth accounts with parent approval. Additive only; the switch starts off.
ALTER TYPE "MessageTemplateKey" ADD VALUE IF NOT EXISTS 'YOUTH_PARENT_APPROVAL';

ALTER TABLE "PlatformSettings"
  ADD COLUMN "youthAccountsEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "youthAccountsSetAt" TIMESTAMP(3),
  ADD COLUMN "youthAccountsSetByUserId" TEXT;

CREATE TABLE "YouthAccountCode" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "rosterMemberId" TEXT NOT NULL,
  "codeHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdByAccountId" TEXT,
  "createdByUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "YouthAccountCode_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "YouthAccountCode_codeHash_key" ON "YouthAccountCode"("codeHash");
CREATE INDEX "YouthAccountCode_organizationId_rosterMemberId_idx" ON "YouthAccountCode"("organizationId", "rosterMemberId");
ALTER TABLE "YouthAccountCode" ADD CONSTRAINT "YouthAccountCode_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "YouthAccountCode" ADD CONSTRAINT "YouthAccountCode_rosterMemberId_fkey" FOREIGN KEY ("rosterMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "YouthAccount" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "organizationId" TEXT,
  "personId" TEXT,
  "sealedBirthDate" TEXT,
  "parentEmail" TEXT,
  "parentMessageId" TEXT,
  "tokenHash" TEXT,
  "linkExpiresAt" TIMESTAMP(3),
  "approvedAt" TIMESTAMP(3),
  "firstApprovedAt" TIMESTAMP(3),
  "firstDeclinedAt" TIMESTAMP(3),
  "declinedAt" TIMESTAMP(3),
  "switchedOffAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "YouthAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "YouthAccount_accountId_key" ON "YouthAccount"("accountId");
CREATE UNIQUE INDEX "YouthAccount_parentMessageId_key" ON "YouthAccount"("parentMessageId");
CREATE UNIQUE INDEX "YouthAccount_tokenHash_key" ON "YouthAccount"("tokenHash");
CREATE INDEX "YouthAccount_organizationId_idx" ON "YouthAccount"("organizationId");
CREATE INDEX "YouthAccount_personId_idx" ON "YouthAccount"("personId");
ALTER TABLE "YouthAccount" ADD CONSTRAINT "YouthAccount_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "YouthAccount" ADD CONSTRAINT "YouthAccount_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "YouthAccount" ADD CONSTRAINT "YouthAccount_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE SET NULL ON UPDATE CASCADE;
