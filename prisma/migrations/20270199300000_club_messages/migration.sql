-- Optional club messages (#1691). Additive: one outbox template key, a table of messages a club's director or deputy
-- sent to the club's own people (unique per club and conference-local day, which is the daily limit), a table linking
-- each message to the outbox rows it queued, and an unsubscribe link that is not tied to an event (its event column
-- may now be empty). Nothing is stored or sent for a club that never switches the feature on. Applying it in
-- production is a human step.

-- AlterEnum
ALTER TYPE "MessageTemplateKey" ADD VALUE 'CLUB_MESSAGE';

-- AlterTable
ALTER TABLE "EmailUnsubscribeToken" ALTER COLUMN "eventId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "ClubMessage" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "sentOn" VARCHAR(10) NOT NULL,
    "requestId" VARCHAR(64) NOT NULL,
    "contentHash" VARCHAR(64) NOT NULL,
    "subject" TEXT NOT NULL,
    "bodyText" TEXT NOT NULL,
    "audienceParents" BOOLEAN NOT NULL DEFAULT false,
    "audienceStaff" BOOLEAN NOT NULL DEFAULT false,
    "classLevels" "ClubClassLevel"[] DEFAULT ARRAY[]::"ClubClassLevel"[],
    "recipientCount" INTEGER NOT NULL,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "sentByAccountId" TEXT,
    "sentByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubMessageDelivery" (
    "messageId" TEXT NOT NULL,
    "outboxMessageId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClubMessageDelivery_pkey" PRIMARY KEY ("messageId","outboxMessageId")
);

-- CreateIndex
CREATE INDEX "ClubMessage_organizationId_createdAt_idx" ON "ClubMessage"("organizationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClubMessage_organizationId_sentOn_key" ON "ClubMessage"("organizationId", "sentOn");

-- CreateIndex
CREATE UNIQUE INDEX "ClubMessage_organizationId_requestId_key" ON "ClubMessage"("organizationId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "ClubMessageDelivery_outboxMessageId_key" ON "ClubMessageDelivery"("outboxMessageId");

-- AddForeignKey
ALTER TABLE "ClubMessage" ADD CONSTRAINT "ClubMessage_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubMessageDelivery" ADD CONSTRAINT "ClubMessageDelivery_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "ClubMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubMessageDelivery" ADD CONSTRAINT "ClubMessageDelivery_outboxMessageId_fkey" FOREIGN KEY ("outboxMessageId") REFERENCES "MessageOutbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

