-- Additive: one new section kind for the shared block builder's document on the public event page (#2190, slice 3).
-- No existing row or value changes; events with no such section look exactly the same.

-- AlterEnum
ALTER TYPE "EventContentSectionKind" ADD VALUE 'SHARED_BLOCKS';
