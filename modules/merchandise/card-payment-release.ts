import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { isPurchaseOrder, staleMerchandisePaymentMs } from "@/modules/merchandise/card-payment-domain";
import { runSerializableTransaction } from "@/modules/payments/serializable";

/** Giving up merchandise card requests Square never confirmed (#147), so their items go back on sale. */

export async function cancelUnpaidPurchase(tx: Prisma.TransactionClient, orderId: string, eventId: string, paymentId: string) {
  const order = await tx.merchandiseOrder.findFirst({ where: { id: orderId, eventId, status: "PENDING" }, select: { clientRequestId: true } });
  if (!order || !isPurchaseOrder(order.clientRequestId)) return;
  await tx.merchandiseOrder.update({ where: { id: orderId }, data: { status: "CANCELLED" } });
  await tx.auditLog.create({
    data: {
      eventId, action: "MERCHANDISE_ORDER_RELEASED", entityType: "MerchandiseOrder", entityId: orderId, correlationId: randomUUID(),
      summary: "Cancelled an unpaid online merchandise order and released its items.",
      metadata: { merchandiseCardPaymentId: paymentId },
    },
  });
}

/**
 * Gives up card requests Square never confirmed (no payment id, older than the hold). A purchase order is cancelled,
 * which releases its stock; an order made with the registration only becomes payable again. Anything Square has
 * acknowledged (a payment id) is never released here.
 */
export async function releaseStaleMerchandisePayments(tx: Prisma.TransactionClient, eventId: string, now: Date) {
  const unconfirmed = { status: "PROCESSING" as const, providerPaymentId: null, lastRequestedAt: { lt: new Date(now.getTime() - staleMerchandisePaymentMs) } };
  const stale = await tx.merchandiseCardPayment.findMany({ where: { eventId, ...unconfirmed }, select: { id: true, orderId: true } });
  let released = 0;
  for (const payment of stale) {
    // Guarded again on write: a webhook or a retry that arrived meanwhile wins.
    const { count } = await tx.merchandiseCardPayment.updateMany({
      where: { id: payment.id, ...unconfirmed },
      data: { status: "CANCELED", activeRegistrationKey: null, failureCode: "NOT_CONFIRMED", failureMessage: "Square never confirmed this payment request.", completedAt: now },
    });
    if (count === 0) continue;
    await cancelUnpaidPurchase(tx, payment.orderId, eventId, payment.id);
    released += 1;
  }
  return released;
}

/** The scheduled sweep's step: the same release for every event that has an overdue request. */
export async function sweepStaleMerchandisePayments(now = new Date()) {
  const events = await getPrisma().merchandiseCardPayment.findMany({
    where: { status: "PROCESSING", providerPaymentId: null, lastRequestedAt: { lt: new Date(now.getTime() - staleMerchandisePaymentMs) } },
    distinct: ["eventId"],
    select: { eventId: true },
  });
  let released = 0;
  let failed = 0;
  for (const { eventId } of events) {
    // One event that cannot be released must not leave the others holding their stock.
    try {
      released += await runSerializableTransaction(
        (tx) => releaseStaleMerchandisePayments(tx, eventId, now),
        () => new Error("Another change happened at the same time."),
      );
    } catch (error) {
      failed += 1;
      logError("Releasing unconfirmed merchandise payments failed for an event.", error);
    }
  }
  return { released, failed };
}
