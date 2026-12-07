import "server-only";

import type { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { CLUB_LEDGER_FEATURE_KEY, conferenceToday } from "@/modules/club-ledger/domain";

/**
 * A club's card payments and refunds as lines in its own ledger (#2095, on #1693). Called inside the webhook's transaction,
 * so a line is added with the payment or refund it belongs to or not at all.
 *
 * - **Only when the club has the ledger on.** A club without it gets nothing, and turning it on later does not back-fill.
 * - **Added once.** The line's idempotency key is the attempt id (payment) or the refund row's id (refund), unique per
 *   club, so a repeat or a retry finds the line it already made. A line the treasurer voided stays voided.
 * - **Whole amounts the payer paid.** A payment is money in for everything the payer paid (price plus any card fee), a refund
 *   is money out for what was refunded, so the balance is payments minus refunds.
 * - The line is shown only to the club's director and deputy, like every ledger line; the audit entry holds ids and amounts only.
 */

type Tx = Parameters<Parameters<ReturnType<typeof getPrisma>["$transaction"]>[0]>[0];

export const CARD_LEDGER_CATEGORY = "Other";

export type CardLedgerLine =
  | { kind: "INCOME"; key: `card-payment:${string}`; organizationId: string; amountCents: number; description: string; at: Date }
  | { kind: "EXPENSE"; key: `card-refund:${string}`; organizationId: string; amountCents: number; description: string; at: Date };

export const cardPaymentLedgerKey = (attemptId: string): `card-payment:${string}` => `card-payment:${attemptId}`;
export const cardRefundLedgerKey = (refundRowId: string): `card-refund:${string}` => `card-refund:${refundRowId}`;

/** Whether the club's ledger already holds the line with this key (false when the club has no ledger). */
export async function hasCardLedgerLine(tx: Tx, organizationId: string, key: string): Promise<boolean> {
  const existing = await tx.clubLedgerEntry.findFirst({ where: { organizationId, idempotencyKey: key }, select: { id: true } });
  return Boolean(existing);
}

/** Adds the line if the club's ledger is on and the line is not there yet. Returns the new line's id, or null when none was added. */
export async function addCardLedgerLine(tx: Tx, line: CardLedgerLine): Promise<string | null> {
  const feature = await tx.clubOptionalFeature.findUnique({
    where: { organizationId_featureKey: { organizationId: line.organizationId, featureKey: CLUB_LEDGER_FEATURE_KEY } },
    select: { id: true },
  });
  if (!feature) return null;
  const existing = await tx.clubLedgerEntry.findFirst({ where: { organizationId: line.organizationId, idempotencyKey: line.key }, select: { id: true } });
  if (existing) return null;
  const created = await tx.clubLedgerEntry.create({
    data: {
      organizationId: line.organizationId,
      kind: line.kind,
      amountCents: line.amountCents,
      occurredOn: conferenceToday(line.at),
      category: CARD_LEDGER_CATEGORY,
      description: line.description.slice(0, 200),
      counterparty: null,
      idempotencyKey: line.key,
    },
    select: { id: true },
  });
  await writeAuditLog({
    action: "CLUB_LEDGER_ENTRY_ADDED",
    entityType: "ClubLedgerEntry",
    entityId: created.id,
    summary: line.kind === "INCOME" ? "Added a card payment to the club ledger." : "Added a card refund to the club ledger.",
    metadata: { organizationId: line.organizationId, entryId: created.id, kind: line.kind, amountCents: line.amountCents, source: "CARD_PAYMENT" },
  }, tx);
  return created.id;
}
