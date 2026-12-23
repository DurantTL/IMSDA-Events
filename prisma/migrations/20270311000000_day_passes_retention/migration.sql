-- Buyer details on every day pass order, paid ones included, are removed a set time after the event ends. The order, its
-- amounts, payment record, status and confirmation code stay. The earlier rule that only a never-paid order could be
-- marked cleared no longer holds.
ALTER TABLE "DayPassOrder" DROP CONSTRAINT IF EXISTS "DayPassOrder_clear_check";
