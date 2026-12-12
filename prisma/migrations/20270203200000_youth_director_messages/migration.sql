-- AlterEnum
ALTER TYPE "MessageTemplateKey" ADD VALUE 'YOUTH_DIRECTOR_MESSAGE';

-- CreateTable
CREATE TABLE "YouthDirectorMessage" (
    "id" TEXT NOT NULL,
    "requestId" VARCHAR(64) NOT NULL,
    "contentHash" VARCHAR(64) NOT NULL,
    "subject" TEXT NOT NULL,
    "bodyText" TEXT NOT NULL,
    "filters" JSONB NOT NULL,
    "recipientCount" INTEGER NOT NULL,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "youthReached" INTEGER NOT NULL DEFAULT 0,
    "sentByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "YouthDirectorMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "YouthDirectorMessage_requestId_key" ON "YouthDirectorMessage"("requestId");

-- CreateIndex
CREATE INDEX "YouthDirectorMessage_createdAt_idx" ON "YouthDirectorMessage"("createdAt");
