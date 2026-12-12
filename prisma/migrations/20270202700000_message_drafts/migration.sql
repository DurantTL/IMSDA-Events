-- Additive: saved block-builder email drafts (#2190) and one message kind for a staff member's test of a draft.
-- No existing row changes.
ALTER TYPE "MessageTemplateKey" ADD VALUE 'BLOCK_EMAIL_TEST';

CREATE TABLE "MessageDraft" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "subject" TEXT NOT NULL DEFAULT '',
    "preheader" TEXT NOT NULL DEFAULT '',
    "document" JSONB NOT NULL,
    "createdByUserId" TEXT,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MessageDraft_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MessageDraft_updatedAt_idx" ON "MessageDraft"("updatedAt");

ALTER TABLE "MessageDraft" ADD CONSTRAINT "MessageDraft_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "MessageDraft" ADD CONSTRAINT "MessageDraft_updatedByUserId_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
