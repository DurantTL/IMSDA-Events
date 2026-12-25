-- One offline payment across several registrations (#118). ADDITIVE ONLY: one new table, one new nullable column on
-- "Payment" (null on every existing row), three switch columns on "PlatformSettings" (off), and triggers. No existing
-- row or value is changed.

-- The check or cash as received. Each registration's share is an ordinary "Payment" row pointing here, so every balance,
-- receipt, export, refund and cancellation reads it as it reads any other payment. What the shares do not add up to is
-- the unallocated remainder: it is on no registration.
CREATE TABLE "SplitPayment" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "reference" TEXT,
    "reason" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "actorNameSnapshot" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SplitPayment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SplitPayment_amount_positive" CHECK ("amountCents" > 0),
    CONSTRAINT "SplitPayment_offline_method" CHECK ("method" IN ('CASH', 'CHECK'))
);

CREATE UNIQUE INDEX "SplitPayment_eventId_idempotencyKey_key" ON "SplitPayment"("eventId", "idempotencyKey");
ALTER TABLE "SplitPayment" ADD CONSTRAINT "SplitPayment_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Payment" ADD COLUMN "splitPaymentId" TEXT;
CREATE INDEX "Payment_splitPaymentId_idx" ON "Payment"("splitPaymentId");
-- NO ACTION, checked at the end of the statement, so deleting an event can cascade both.
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_splitPaymentId_fkey" FOREIGN KEY ("splitPaymentId") REFERENCES "SplitPayment"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "PlatformSettings"
  ADD COLUMN "splitPaymentsEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "splitPaymentsSetAt" TIMESTAMP(3),
  ADD COLUMN "splitPaymentsSetByUserId" TEXT;

-- Append-only: a DELETE is only the cascade from a deleted event.
CREATE OR REPLACE FUNCTION "reject_split_payment_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'SplitPayment rows are append-only';
END;
$$;

CREATE TRIGGER "SplitPayment_append_only"
BEFORE UPDATE OR DELETE ON "SplitPayment"
FOR EACH ROW EXECUTE FUNCTION "reject_split_payment_mutation"();

-- A payment never joins, leaves or changes its split after it is written.
CREATE OR REPLACE FUNCTION "reject_payment_split_change"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."splitPaymentId" IS DISTINCT FROM OLD."splitPaymentId" THEN
    RAISE EXCEPTION 'Payment.splitPaymentId cannot change';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Payment_split_fixed"
BEFORE UPDATE OF "splitPaymentId" ON "Payment"
FOR EACH ROW EXECUTE FUNCTION "reject_payment_split_change"();

-- The shares of a split never add up to more than what was received, and belong to its event and method. Checked at
-- commit, with the split row locked so two writers cannot both pass. Each share's "PaymentAllocation" rows are bounded
-- by the share itself (#118), so allocations never exceed the amount received.
CREATE OR REPLACE FUNCTION "check_split_payment_total"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  split RECORD;
  shared_cents BIGINT;
BEGIN
  IF NEW."splitPaymentId" IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT "eventId", "amountCents", "method" INTO split FROM "SplitPayment" WHERE "id" = NEW."splitPaymentId" FOR NO KEY UPDATE;
  IF split."eventId" <> NEW."eventId" OR split."method" <> NEW."method" THEN
    RAISE EXCEPTION 'SplitPayment: payment % does not match its split''s event and method', NEW."id";
  END IF;
  SELECT COALESCE(sum(round("amount" * 100)), 0) INTO shared_cents FROM "Payment" WHERE "splitPaymentId" = NEW."splitPaymentId";
  IF shared_cents > split."amountCents" THEN
    RAISE EXCEPTION 'SplitPayment: split % is shared out as % cents but is only %', NEW."splitPaymentId", shared_cents, split."amountCents";
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "Payment_within_split"
AFTER INSERT OR UPDATE OF "amount", "eventId", "method", "splitPaymentId" ON "Payment"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "check_split_payment_total"();
