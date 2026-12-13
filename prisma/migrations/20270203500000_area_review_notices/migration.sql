-- Area Coordinator review notices (#1701). Additive: two outbox template keys, nothing else.

-- AlterEnum
ALTER TYPE "MessageTemplateKey" ADD VALUE 'AREA_REVIEW_ITEMS_RETURNED';
ALTER TYPE "MessageTemplateKey" ADD VALUE 'AREA_REVIEW_RESUBMITTED';
