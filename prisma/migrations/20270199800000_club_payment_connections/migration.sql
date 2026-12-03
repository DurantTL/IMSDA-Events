-- #2093: club card payments, part 1 (connect a church's own payment account to a club). Additive only: two enums and two new
-- tables. Nothing is charged. Applying it in production is a human step.

-- CreateEnum
CREATE TYPE "ClubPaymentProvider" AS ENUM ('SQUARE', 'STRIPE', 'PAYPAL');

-- CreateEnum
CREATE TYPE "ClubPaymentConnectionStatus" AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'PAUSED', 'DISCONNECTED');

-- CreateTable
CREATE TABLE "ClubPaymentConnection" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "provider" "ClubPaymentProvider" NOT NULL,
    "status" "ClubPaymentConnectionStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "providerAccountId" TEXT,
    "providerLocationId" TEXT,
    "businessName" TEXT,
    "sealedAccessToken" TEXT,
    "sealedRefreshToken" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "connectedByAccountId" TEXT,
    "connectedByUserId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvedByUserId" TEXT,
    "pausedAt" TIMESTAMP(3),
    "pausedByUserId" TEXT,
    "disconnectedAt" TIMESTAMP(3),
    "disconnectedByAccountId" TEXT,
    "disconnectedByUserId" TEXT,
    "revokeOutcome" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubPaymentConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubPaymentOAuthState" (
    "id" TEXT NOT NULL,
    "stateHash" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "provider" "ClubPaymentProvider" NOT NULL,
    "accountId" TEXT,
    "userId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubPaymentOAuthState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClubPaymentConnection_organizationId_status_idx" ON "ClubPaymentConnection"("organizationId", "status");

-- CreateIndex
CREATE INDEX "ClubPaymentConnection_status_tokenExpiresAt_idx" ON "ClubPaymentConnection"("status", "tokenExpiresAt");

-- A club has at most one connection that is not disconnected. Prisma cannot express a partial unique index.
CREATE UNIQUE INDEX "ClubPaymentConnection_one_live_per_club" ON "ClubPaymentConnection"("organizationId") WHERE "status" <> 'DISCONNECTED';

-- CreateIndex
CREATE UNIQUE INDEX "ClubPaymentOAuthState_stateHash_key" ON "ClubPaymentOAuthState"("stateHash");

-- CreateIndex
CREATE INDEX "ClubPaymentOAuthState_expiresAt_idx" ON "ClubPaymentOAuthState"("expiresAt");

-- AddForeignKey
ALTER TABLE "ClubPaymentConnection" ADD CONSTRAINT "ClubPaymentConnection_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubPaymentOAuthState" ADD CONSTRAINT "ClubPaymentOAuthState_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
