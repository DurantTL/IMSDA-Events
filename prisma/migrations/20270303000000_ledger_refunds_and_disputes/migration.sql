-- Accounting ledger, refunds and disputes (#119). ADDITIVE ONLY: three new tables with their keys, and triggers. No
-- existing row or column is changed. "RefundAllocation" is filled with one row per existing refund (at the end).
-- Shadow mode: "Refund" and "Payment" stay authoritative.

-- CreateTable
CREATE TABLE "RefundAllocation" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefundAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentDispute" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'SQUARE',
    "environment" TEXT NOT NULL,
    "providerDisputeId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "reason" TEXT,
    "state" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3) NOT NULL,
    "providerVersion" INTEGER NOT NULL DEFAULT 0,
    "stateChangedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentDisputeStateChange" (
    "id" TEXT NOT NULL,
    "disputeId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "providerVersion" INTEGER NOT NULL DEFAULT 0,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentDisputeStateChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RefundAllocation_refundId_idx" ON "RefundAllocation"("refundId");

-- CreateIndex
CREATE INDEX "RefundAllocation_registrationId_idx" ON "RefundAllocation"("registrationId");

-- CreateIndex
CREATE INDEX "RefundAllocation_eventId_idx" ON "RefundAllocation"("eventId");

-- CreateIndex
CREATE INDEX "PaymentDispute_eventId_idx" ON "PaymentDispute"("eventId");

-- CreateIndex
CREATE INDEX "PaymentDispute_paymentId_idx" ON "PaymentDispute"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentDispute_provider_environment_providerDisputeId_key" ON "PaymentDispute"("provider", "environment", "providerDisputeId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentDisputeStateChange_disputeId_providerVersion_state_key" ON "PaymentDisputeStateChange"("disputeId", "providerVersion", "state");

-- AddForeignKey
ALTER TABLE "RefundAllocation" ADD CONSTRAINT "RefundAllocation_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundAllocation" ADD CONSTRAINT "RefundAllocation_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundAllocation" ADD CONSTRAINT "RefundAllocation_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentDispute" ADD CONSTRAINT "PaymentDispute_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentDispute" ADD CONSTRAINT "PaymentDispute_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentDisputeStateChange" ADD CONSTRAINT "PaymentDisputeStateChange_disputeId_fkey" FOREIGN KEY ("disputeId") REFERENCES "PaymentDispute"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Append-only, as the other ledger tables: a DELETE is only a foreign key's own cascade.
CREATE OR REPLACE FUNCTION "reject_refund_ledger_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER "RefundAllocation_append_only"
BEFORE UPDATE OR DELETE ON "RefundAllocation"
FOR EACH ROW EXECUTE FUNCTION "reject_refund_ledger_mutation"();

CREATE TRIGGER "PaymentDisputeStateChange_append_only"
BEFORE UPDATE OR DELETE ON "PaymentDisputeStateChange"
FOR EACH ROW EXECUTE FUNCTION "reject_refund_ledger_mutation"();

-- A refund's allocations never add up to more than the refund. Checked at commit, with the refund row locked.
CREATE OR REPLACE FUNCTION "check_refund_allocation_total"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  refunded_cents BIGINT;
  allocated_cents BIGINT;
BEGIN
  SELECT round("amount" * 100) INTO refunded_cents FROM "Refund" WHERE "id" = NEW."refundId" FOR UPDATE;
  IF refunded_cents IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(sum("amountCents"), 0) INTO allocated_cents FROM "RefundAllocation" WHERE "refundId" = NEW."refundId";
  IF allocated_cents > refunded_cents THEN
    RAISE EXCEPTION 'RefundAllocation: refund % is allocated % cents but is only %', NEW."refundId", allocated_cents, refunded_cents;
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "RefundAllocation_within_refund"
AFTER INSERT ON "RefundAllocation"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "check_refund_allocation_total"();

-- A refund comes off the registration its payment counts toward; a changed amount appends the difference.
CREATE OR REPLACE FUNCTION "allocate_refund"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target TEXT;
  held RECORD;
BEGIN
  SELECT "registrationId" INTO target FROM "Payment" WHERE "id" = NEW."paymentId";
  IF TG_OP = 'INSERT' THEN
    INSERT INTO "RefundAllocation" ("id", "eventId", "refundId", "registrationId", "amountCents")
    VALUES (gen_random_uuid()::text, NEW."eventId", NEW."id", target, round(NEW."amount" * 100)::INTEGER);
  ELSIF NEW."paymentId" IS DISTINCT FROM OLD."paymentId" THEN
    FOR held IN
      SELECT "registrationId", sum("amountCents")::INTEGER AS cents FROM "RefundAllocation"
      WHERE "refundId" = NEW."id" GROUP BY "registrationId" HAVING sum("amountCents") <> 0
    LOOP
      INSERT INTO "RefundAllocation" ("id", "eventId", "refundId", "registrationId", "amountCents")
      VALUES (gen_random_uuid()::text, OLD."eventId", NEW."id", held."registrationId", -held.cents);
    END LOOP;
    INSERT INTO "RefundAllocation" ("id", "eventId", "refundId", "registrationId", "amountCents")
    VALUES (gen_random_uuid()::text, NEW."eventId", NEW."id", target, round(NEW."amount" * 100)::INTEGER);
  ELSIF NEW."amount" IS DISTINCT FROM OLD."amount" THEN
    INSERT INTO "RefundAllocation" ("id", "eventId", "refundId", "registrationId", "amountCents")
    VALUES (gen_random_uuid()::text, NEW."eventId", NEW."id", target, round(NEW."amount" * 100)::INTEGER - round(OLD."amount" * 100)::INTEGER);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER "Refund_allocate"
AFTER INSERT OR UPDATE OF "amount", "paymentId" ON "Refund"
FOR EACH ROW EXECUTE FUNCTION "allocate_refund"();

-- A payment moved to another registration takes its refunds with it.
CREATE OR REPLACE FUNCTION "move_refund_allocations"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  held RECORD;
BEGIN
  FOR held IN
    SELECT a."refundId", a."registrationId", sum(a."amountCents")::INTEGER AS cents
    FROM "RefundAllocation" a JOIN "Refund" r ON r."id" = a."refundId"
    WHERE r."paymentId" = NEW."id" AND a."registrationId" <> NEW."registrationId"
    GROUP BY a."refundId", a."registrationId" HAVING sum(a."amountCents") <> 0
  LOOP
    INSERT INTO "RefundAllocation" ("id", "eventId", "refundId", "registrationId", "amountCents")
    VALUES (gen_random_uuid()::text, NEW."eventId", held."refundId", held."registrationId", -held.cents),
           (gen_random_uuid()::text, NEW."eventId", held."refundId", NEW."registrationId", held.cents);
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE TRIGGER "Payment_move_refund_allocations"
AFTER UPDATE OF "registrationId" ON "Payment"
FOR EACH ROW WHEN (NEW."registrationId" IS DISTINCT FROM OLD."registrationId")
EXECUTE FUNCTION "move_refund_allocations"();

-- Existing refunds: one full allocation each. Creating the trigger above holds back writes to "Refund" until this
-- commits. Safe to run again: it skips refunds that have one.
INSERT INTO "RefundAllocation" ("id", "eventId", "refundId", "registrationId", "amountCents", "createdAt")
SELECT gen_random_uuid()::text, r."eventId", r."id", p."registrationId", round(r."amount" * 100)::INTEGER, r."createdAt"
FROM "Refund" r JOIN "Payment" p ON p."id" = r."paymentId"
WHERE NOT EXISTS (SELECT 1 FROM "RefundAllocation" a WHERE a."refundId" = r."id");
