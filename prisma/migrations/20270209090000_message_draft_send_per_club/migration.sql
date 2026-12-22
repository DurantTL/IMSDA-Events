-- Sending one staff draft to several clubs at once (#2190): a draft now has one send record per club, not one in all.
-- Existing rows are unchanged; each already has a single club.
CREATE UNIQUE INDEX IF NOT EXISTS "MessageDraftSend_draftId_organizationId_key" ON "MessageDraftSend"("draftId", "organizationId");
DROP INDEX IF EXISTS "MessageDraftSend_draftId_key";
