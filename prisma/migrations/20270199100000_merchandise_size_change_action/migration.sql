-- Staff size change on an unpaid merchandise order (#148). Additive: one enum value and three plain id columns so the
-- change is recorded in the order history and a retry can be matched exactly. A size change leaves the order's status
-- as it was, so the transition check now lets that one action keep the same status. Applying it in production is a human step.

-- AlterEnum
ALTER TYPE "MerchandiseOrderAction" ADD VALUE 'CHANGE_SIZE';

-- AlterTable
ALTER TABLE "MerchandiseOrderStatusChange"
  ADD COLUMN "lineId" TEXT,
  ADD COLUMN "fromVariantId" TEXT,
  ADD COLUMN "toVariantId" TEXT;

-- The ::text cast keeps the new enum value out of a same-transaction comparison.
ALTER TABLE "MerchandiseOrderStatusChange" DROP CONSTRAINT "MerchandiseOrderStatusChange_transition_check";
ALTER TABLE "MerchandiseOrderStatusChange" ADD CONSTRAINT "MerchandiseOrderStatusChange_transition_check"
  CHECK ("fromStatus" <> "toStatus" OR "action"::text = 'CHANGE_SIZE');
