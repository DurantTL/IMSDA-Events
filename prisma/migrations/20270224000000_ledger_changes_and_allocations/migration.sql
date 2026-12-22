-- Accounting ledger, next shadow step (#118, #120). ADDITIVE ONLY: six values on an existing enum, one new table with its
-- keys, and triggers. No existing row or column is changed. The new table is filled with one row per existing payment (see
-- the end of this file). Shadow mode: "Payment" and "Registration"."totalAmount" stay authoritative.

ALTER TYPE "RegistrationLedgerSourceType" ADD VALUE IF NOT EXISTS 'STAFF_ADJUSTMENT';
ALTER TYPE "RegistrationLedgerSourceType" ADD VALUE IF NOT EXISTS 'CARD_SURCHARGE';
ALTER TYPE "RegistrationLedgerSourceType" ADD VALUE IF NOT EXISTS 'PAYMENT_CHOICE';
ALTER TYPE "RegistrationLedgerSourceType" ADD VALUE IF NOT EXISTS 'MEMBER_TRANSFER';
ALTER TYPE "RegistrationLedgerSourceType" ADD VALUE IF NOT EXISTS 'STAFF_TOTAL_EDIT';
ALTER TYPE "RegistrationLedgerSourceType" ADD VALUE IF NOT EXISTS 'IMPORT_UPDATE';

CREATE TABLE "PaymentAllocation" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentAllocation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PaymentAllocation_paymentId_idx" ON "PaymentAllocation"("paymentId");
CREATE INDEX "PaymentAllocation_registrationId_idx" ON "PaymentAllocation"("registrationId");
CREATE INDEX "PaymentAllocation_eventId_idx" ON "PaymentAllocation"("eventId");

ALTER TABLE "PaymentAllocation" ADD CONSTRAINT "PaymentAllocation_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PaymentAllocation" ADD CONSTRAINT "PaymentAllocation_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PaymentAllocation" ADD CONSTRAINT "PaymentAllocation_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Append-only, in the pattern of the registration ledger: a DELETE is only the cascade from a deleted payment,
-- registration or event.
CREATE OR REPLACE FUNCTION "reject_payment_allocation_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'PaymentAllocation rows are append-only';
END;
$$;

CREATE TRIGGER "PaymentAllocation_append_only"
BEFORE UPDATE OR DELETE ON "PaymentAllocation"
FOR EACH ROW EXECUTE FUNCTION "reject_payment_allocation_mutation"();

-- A payment's allocations never add up to more than the payment. Checked at commit, so a change that moves money between
-- registrations (a minus row and a plus row) is judged as a whole. The payment row is locked so two writers cannot both
-- pass the check.
CREATE OR REPLACE FUNCTION "check_payment_allocation_total"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  paid_cents BIGINT;
  allocated_cents BIGINT;
BEGIN
  SELECT round("amount" * 100) INTO paid_cents FROM "Payment" WHERE "id" = NEW."paymentId" FOR UPDATE;
  IF paid_cents IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(sum("amountCents"), 0) INTO allocated_cents FROM "PaymentAllocation" WHERE "paymentId" = NEW."paymentId";
  IF allocated_cents > paid_cents THEN
    RAISE EXCEPTION 'PaymentAllocation: payment % is allocated % cents but is only %', NEW."paymentId", allocated_cents, paid_cents;
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "PaymentAllocation_within_payment"
AFTER INSERT ON "PaymentAllocation"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "check_payment_allocation_total"();

-- Every path that writes a payment (Square, a staff entry, an import, the seed) allocates it here, so none can be missed:
-- a new payment is allocated in full to its registration; a changed amount or registration appends the difference.
CREATE OR REPLACE FUNCTION "allocate_payment"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  new_cents INTEGER := round(NEW."amount" * 100);
  held RECORD;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO "PaymentAllocation" ("id", "eventId", "paymentId", "registrationId", "amountCents")
    VALUES (gen_random_uuid()::text, NEW."eventId", NEW."id", NEW."registrationId", new_cents);
  ELSIF NEW."registrationId" IS DISTINCT FROM OLD."registrationId" THEN
    FOR held IN
      SELECT "registrationId", sum("amountCents")::INTEGER AS cents FROM "PaymentAllocation"
      WHERE "paymentId" = NEW."id" GROUP BY "registrationId" HAVING sum("amountCents") <> 0
    LOOP
      INSERT INTO "PaymentAllocation" ("id", "eventId", "paymentId", "registrationId", "amountCents")
      VALUES (gen_random_uuid()::text, OLD."eventId", NEW."id", held."registrationId", -held.cents);
    END LOOP;
    INSERT INTO "PaymentAllocation" ("id", "eventId", "paymentId", "registrationId", "amountCents")
    VALUES (gen_random_uuid()::text, NEW."eventId", NEW."id", NEW."registrationId", new_cents);
  ELSIF NEW."amount" IS DISTINCT FROM OLD."amount" THEN
    INSERT INTO "PaymentAllocation" ("id", "eventId", "paymentId", "registrationId", "amountCents")
    VALUES (gen_random_uuid()::text, NEW."eventId", NEW."id", NEW."registrationId", new_cents - round(OLD."amount" * 100)::INTEGER);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER "Payment_allocate"
AFTER INSERT OR UPDATE OF "amount", "registrationId" ON "Payment"
FOR EACH ROW EXECUTE FUNCTION "allocate_payment"();

-- Existing payments: one full allocation each. Creating the trigger above locks "Payment" against writes until this
-- migration commits, so no payment is missed or allocated twice. Safe to run again: it skips payments that have one.
INSERT INTO "PaymentAllocation" ("id", "eventId", "paymentId", "registrationId", "amountCents", "createdAt")
SELECT gen_random_uuid()::text, p."eventId", p."id", p."registrationId", round(p."amount" * 100)::INTEGER, p."createdAt"
FROM "Payment" p
WHERE NOT EXISTS (SELECT 1 FROM "PaymentAllocation" a WHERE a."paymentId" = p."id");
