-- Additive: the one send of a club's block email draft (#2190, step 5). A new table; no existing row changes. Safe to
-- re-run. Applying it in production is a human step.
CREATE TABLE IF NOT EXISTS "MessageDraftSend" (
  "id" TEXT NOT NULL,
  "draftId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "requestId" VARCHAR(64) NOT NULL,
  "recipientCount" INTEGER NOT NULL,
  "skippedCount" INTEGER NOT NULL DEFAULT 0,
  "parentCount" INTEGER NOT NULL DEFAULT 0,
  "staffCount" INTEGER NOT NULL DEFAULT 0,
  "audience" JSONB NOT NULL,
  "sentByAccountId" TEXT,
  "sentByUserId" TEXT,
  "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MessageDraftSend_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "MessageDraftSend_draftId_key" ON "MessageDraftSend"("draftId");
CREATE INDEX IF NOT EXISTS "MessageDraftSend_organizationId_sentAt_idx" ON "MessageDraftSend"("organizationId", "sentAt");

DO $$ BEGIN
  ALTER TABLE "MessageDraftSend" ADD CONSTRAINT "MessageDraftSend_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "MessageDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
