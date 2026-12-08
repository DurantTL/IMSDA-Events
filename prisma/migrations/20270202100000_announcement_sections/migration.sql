-- Ready-made sections for an event announcement (#837). Additive only: one nullable JSON column holding a versioned
-- payload. No row is changed or removed; every existing announcement keeps a NULL value and its Markdown body.
-- Applying it in production is a human step.

-- AlterTable
ALTER TABLE "Announcement" ADD COLUMN "sections" JSONB;
