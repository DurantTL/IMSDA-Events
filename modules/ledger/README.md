# Ledger module (slice 1 of #74, issue #117)

An append-only record of every charge, discount and credit on a registration. Slice 1 runs it in **shadow mode**:
nothing user-visible reads it, `Registration.totalAmount` is still written exactly as before and stays authoritative,
and a health view proves the two agree. Later slices (payments, allocations, refunds, adjustments, cutover) build on it.

## Model: `RegistrationLedgerEntry`

| Column | Meaning |
| --- | --- |
| `eventId`, `registrationId` | Both cascade on delete (a deleted registration or event takes its entries with it). |
| `kind` | `CHARGE`, `DISCOUNT` or `CREDIT`. |
| `amountCents` | Integer cents, **signed**: `CHARGE >= 0`, `DISCOUNT <= 0`, `CREDIT <= 0` (a database `CHECK`). A registration's total is the plain sum of its entries. |
| `currency` | `USD` unless the form says otherwise. |
| `pricingSnapshot` | Required JSON: the **money-only** pricing facts behind the entry (line key, amount, pricing label and attendee position, never the free-text line label, which names the attendee; totals; the promo rule; before and after totals for an amendment). Built by `moneyOnlyPricingSnapshot` on both the live and backfill paths. Names, attendee labels and contact details never reach a row, because a row can never be erased (`stripPersonalKeys` is a backstop at the write). |
| `sourceType`, `sourceId` | See also "Every other change to a total" below. `REGISTRATION_SUBMISSION` (the registration id), `AMENDMENT` (the `RegistrationOperation` id), `PROMO_REDEMPTION` (the `PromoCodeRedemption` id) or `STAFF_PRICE_OVERRIDE` (the price-override `RegistrationAdjustment` id, or the id of its reversal; #1509). |
| `origin` | `LIVE` (written with the change) or `BACKFILL` (reconstructed by the script). |
| `actorType`, `actorId`, `actorNameSnapshot` | An immutable snapshot of who made the change. **No foreign keys**: `SET NULL` would be an UPDATE, and removing a user must not rewrite history. Only a staff member's name is kept; a director or group contact is an id only. |
| `reason`, `createdAt` | Optional short reason (not used for amendments: their free-text reason stays on the operation) and the time. |

`(sourceType, sourceId, kind)` is unique. It is the idempotency key live writes and the backfill share, so a re-run never
duplicates. Indexes: `(registrationId, createdAt)` and `(eventId)`.

## Money and the conversion boundary

The ledger holds integer cents, the representation the application reasons in. `Registration.totalAmount`,
`Payment.amount` and `Refund.amount` are `Decimal(12,2)`. The **only** place a Decimal becomes cents is
`moneyToCents` (`modules/payments/square-domain.ts`), applied when the reconciliation or the backfill reads
`Registration.totalAmount`. Live writers already hold cents (the same integer they store as `cents / 100`), so they never
convert.

## Append-only, in two layers

1. **Code.** `entries.ts` exports only create and append functions. `tests/ledger-append-only-guard.test.ts` scans
   `modules/`, `app/`, `scripts/` and `prisma/` and fails on any `registrationLedgerEntry.update`, `updateMany`, `upsert`,
   `delete` or `deleteMany`, or raw SQL that changes a ledger row.
2. **Database.** A trigger raises on every `UPDATE`, and on a `DELETE` unless it is the foreign key's own cascade from a
   deleted registration or event (`pg_trigger_depth() > 1`, because the cascade runs inside the referential-integrity
   trigger). A correction is always a new entry. `TRUNCATE` is not a row operation and is not covered. The migration is
   `20261206100000_registration_ledger_entries` (additive only).

## What writes entries (same transaction as the stored total)

| Writer | Entries |
| --- | --- |
| Public form submission (`forms/public-repository.ts`) | `CHARGE` = stored total + the registration-level promo discount actually applied; the discount is its own entry, so the two sum exactly to the stored total. A waitlisted registration (no processing fee) splits the same way. A per-person code (#397) is already a `PROMO_CODE` adjustment line inside the total, so it stays in the one charge (its amount is in the snapshot). |
| `recordPromoCodeRedemption` (`promo-codes/repository.ts`) | `DISCOUNT` of minus the applied discount, keyed to the redemption, snapshot of the code's rule. A zero discount writes nothing. |
| Staff-created registration, staff invitation, import of a new registration | `CHARGE` of the stored total (0 cents when the total is zero, so every registration has an entry). |
| Amendment repricing (`registrations/amendments-repository.ts`) | The change in total (`final - previous`) as `CHARGE` (up) or `CREDIT` (down), keyed to the `RegistrationOperation`, actor from the operation. No change, no entry. |

Cancelling a registration changes nothing here: totals are preserved, so are the entries.

## `deriveRegistrationTotalCents(entries)`

Pure, in `domain.ts`. Nothing user-visible calls it in slice 1; the shadow reconciliation uses it as the proof that the
entries reproduce today's number. Slice 5 switches reads to it.

## Backfill (`backfill.ts`, `npm run ledger:backfill`)

Run by hand, never from the seed, a migration, postinstall, the Docker entrypoint or app start. Dry run by default;
`--apply` writes; `--event <id>` limits it. It rebuilds history without flattening it:

- The opening `CHARGE` (and the promo `DISCOUNT`) come from the **original public submission's pricing snapshot**
  (`PublicRegistrationSubmission.pricingSnapshot.totalCents` and `discountAmountCents`, which equal what was stored in
  `totalAmount` at creation, waitlisted registrations included). A later change the ledger does not record yet (a staff
  adjustment, card surcharge, payment-choice change, transfer) is therefore **not** folded into the opening charge: it shows
  as a residual, the same for old and new registrations. Only when there is no submission snapshot (staff-created,
  imported, seeded) does it fall back to the total before the first amendment, then today's total.
- Each amendment whose snapshots show a change in total is a `CHARGE` or `CREDIT`.
- It **fails closed**: an amendment still to be rebuilt without before and after totals fails that registration and writes
  nothing for it; a registration whose entries already equal its total is left alone; the promo discount is only planned
  together with the submission charge.
- **It never writes a balancing entry.** What is left over is reported as a residual and left for the health view. Expect
  residuals after the backfill for registrations that had staff adjustments, card surcharges, payment-choice changes,
  transfers, direct total edits or import updates. They are expected until slices 2 to 5.

One small transaction per registration.

## Shadow reconciliation (`reconciliation.ts`) and the health view

For each registration it compares `deriveRegistrationTotalCents(entries)` with `moneyToCents(totalAmount)` and returns
the failing ones (expected, ledger, difference, entry count, and whether it has no entries). It backs
`scripts/verify-ledger-shadow.ts` (`npm run test:ledger-shadow`, CI) and the read-only page
`/more/ledger-health` ("Ledger check"), which needs the same permission as Payments (`MANAGE_FINANCE`).

## Every other change to a total

`appendTotalChange` records the difference in the same transaction as the write: `CHARGE` up, `CREDIT` down
(`DISCOUNT` for a discount, scholarship, sponsorship or promo-code line). It skips a repeated key instead of throwing;
a gap shows on the Ledger check page. Any other database error rolls back the change with it.

| Change | `sourceType` | `sourceId` |
| --- | --- | --- |
| Staff, meal and issued-item lines, and reversals (`registrations/adjustments.ts`) | `STAFF_ADJUSTMENT` | the adjustment line (price overrides keep `STAFF_PRICE_OVERRIDE`) |
| Card fee added or taken back (`payments/square-repository.ts`) | `CARD_SURCHARGE` | the payment attempt, or the refund |
| Card or pay later after a waitlist promotion (`payments/payment-choice-repository.ts`) | `PAYMENT_CHOICE` | the choice operation |
| A person moving between clubs (`club-transfers/repository.ts`) | `MEMBER_TRANSFER` | move and registration |
| Import updating a registration (`imports/repository.ts`) | `IMPORT_UPDATE` | the import record |

`tests/ledger-append-only-guard.test.ts` fails if a module writes `totalAmount` without importing the ledger.

Changes made **before** these writers shipped stay as differences on the health view. The backfill never plugs them;
whether to post opening balancing entries is an accounting decision.

## Payment allocations (`PaymentAllocation`, #118)

How much of each payment counts toward which registration, in signed cents, append-only. Database triggers on
`Payment` write them, so every payment path (Square, staff entry, import, seed) is covered: an insert allocates the full
amount; a changed amount or registration appends the difference. The migration allocates every existing payment. A
deferred constraint refuses allocations above the payment's amount. Status is not copied: a reader counts the
allocations of succeeded payments. The health view and `test:ledger-shadow` compare the two per registration.

### One check or cash across several registrations

`SplitPayment` is what was received (amount, check or cash, reference, reason, who). Each registration's share is an
ordinary `Payment` with `splitPaymentId`, so balances, receipts, exports, refunds, cancellations and both allocation
tables read it with no special case. The database refuses shares above the amount received, a change to a payment's
split, and any update or delete of the record (`20270421000000_split_payments`). What the shares do not cover is the
unallocated remainder: it is listed on the Payments page, the event money report and money across events, and is on no
registration. Code: `modules/payments/split-payment-repository.ts`; check: `npm run test:split-payments`. Off until a
system administrator turns it on in Platform settings.

**There is no correction path.** A mistyped amount received cannot be edited or deleted, and a remainder that was given
back cannot be recorded: it stays listed as unallocated, warns at event closeout and stays in the money reports. Only a
share can be refunded, on its own registration. Applying a remainder later and overpayment credit are slice 4; neither
is built.

## Refund allocations and disputes (#119)

`RefundAllocation` is the refund side, written by triggers on `Refund` (and moved with its payment), with the same
append-only rule, limit and health check.

`PaymentDispute` records a card dispute from Square's `dispute.created` and `dispute.state.updated` notices
(`payments/dispute-repository.ts`), with every reported state in `PaymentDisputeStateChange`. A dispute is not a refund:
it moves no balance, creates no refund and sends Square nothing. It alerts a person when it opens, when it comes to need evidence and when it is lost, and when a new
dispute matches no payment here.
The Square webhook subscription must include the two dispute events.

Not built: recording processor fees as absorbed or passed through (waits on how the treasurer wants them shown), and
what a lost dispute does to a balance.

## Why this table cascades (unlike `RegistrationOperation` and the asset ledger)

`RegistrationOperation` and `AssetLedgerEntry` are `RESTRICT` and are removed explicitly by the event deletion service
under the transaction-local `imsda.event_deletion` setting. Ledger entries instead cascade from the registration and the
event, and the trigger allows only that cascade (`pg_trigger_depth() > 1`). The reason is that registrations and events are
already deleted by existing flows (the event deletion service, cleanup scripts, scripts that tidy fixtures), and a
`RESTRICT` key would break every one of them. The cost is that the cascade is the one way a ledger row can disappear, so
**a future direct registration delete path must be reviewed**: before one is added, decide whether the ledger should keep
the money history (and then move this table to the `RESTRICT` plus `imsda.event_deletion` pattern).
