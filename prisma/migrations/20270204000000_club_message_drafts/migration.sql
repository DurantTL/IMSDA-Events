-- Additive: a club's own block email drafts (#2190). A draft with no club is a staff draft, as before; no existing row
-- changes. Safe to re-run. Applying it in production is a human step.
ALTER TABLE "MessageDraft" ADD COLUMN IF NOT EXISTS "organizationId" TEXT,
ADD COLUMN IF NOT EXISTS "createdByAccountId" TEXT,
ADD COLUMN IF NOT EXISTS "updatedByAccountId" TEXT;

CREATE INDEX IF NOT EXISTS "MessageDraft_organizationId_updatedAt_idx" ON "MessageDraft"("organizationId", "updatedAt");

DO $$ BEGIN
  ALTER TABLE "MessageDraft" ADD CONSTRAINT "MessageDraft_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "MessageDraft" ADD CONSTRAINT "MessageDraft_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "MessageDraft" ADD CONSTRAINT "MessageDraft_updatedByAccountId_fkey" FOREIGN KEY ("updatedByAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
