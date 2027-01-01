import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { deliverEventDecisionEmail, queueEventDecisionEmail } from "@/modules/communications/decision-emails";
import { buildMerchandiseReceiptBlock } from "@/modules/communications/message-blocks";
import { enqueueMerchandiseReceiptMessage } from "@/modules/communications/transactional-messages";
import { assertEventOpenForMoney } from "@/modules/events/money-lock";
import { merchandiseOrderStatusWords, type MerchandiseOrderStatusValue } from "@/modules/merchandise/domain";
import { staleMerchandisePaymentMs } from "@/modules/merchandise/card-payment-domain";
import { soldByVariant } from "@/modules/merchandise/registration-orders";
import {
  formatReceiptNumber,
  planMerchandiseSizeChange,
  sizeChangeHistoryText,
  type MerchandiseSizeChangeInput,
  merchandisePaymentMethodLine,
  planMerchandiseOrderTransition,
  type MerchandiseOrderActionInput,
  type MerchandiseOrderActionValue,
} from "@/modules/merchandise/order-actions-domain";

/**
 * Mark paid, comp and cancel for one merchandise order (#148). One transaction per action. The caller (the route)
 * checks who may do it; this module does not, so never expose it to a request without that check.
 *
 * This records what staff already know. It never calls Square, never charges a card and never refunds: Mark paid takes
 * the full order total (no partial amounts), and a paid order cannot be cancelled here.
 *
 * Two staff acting at once: the status change is a conditional update on the status the action started from, so only
 * one of them changes the order; the other gets a clear "already changed" answer (or the stored result when it was the
 * same submission retried). A retry with the same `clientRequestId` returns the stored result and writes nothing new.
 */

export type MerchandiseOrderActionErrorCode = "FINANCE_REQUIRED" | "ORDER_NOT_FOUND" | "ORDER_NOT_ACTIONABLE" | "PAID_ORDER_NEEDS_REFUND" | "IDEMPOTENCY_CONFLICT" | "PAID_ORDER_NEEDS_EXCHANGE" | "LINE_NOT_FOUND" | "SIZE_NOT_AVAILABLE" | "SIZE_SOLD_OUT" | "SIZE_PRICE_DIFFERS" | "SIZE_UNCHANGED";

export class MerchandiseOrderActionError extends Error {
  constructor(public readonly code: MerchandiseOrderActionErrorCode, message: string, public readonly status: 403 | 404 | 409) {
    super(message);
    this.name = "MerchandiseOrderActionError";
  }
}

export type MerchandiseOrderActionResult = {
  replayed: boolean;
  order: {
    id: string;
    status: MerchandiseOrderStatusValue;
    statusWord: string;
    receiptNumber: string | null;
    paymentMethod: string | null;
    paymentReference: string | null;
    paidAt: string | null;
  };
};

const orderSelect = {
  id: true, status: true, totalCents: true, subtotalCents: true, feeCents: true, taxCents: true,
  registrationId: true, receiptNumber: true, paymentMethod: true, paymentReference: true, paidAt: true,
} as const;

type OrderRow = { id: string; status: MerchandiseOrderStatusValue; receiptNumber: string | null; paymentMethod: string | null; paymentReference: string | null; paidAt: Date | null };

function toResult(order: OrderRow, replayed: boolean): MerchandiseOrderActionResult {
  return {
    replayed,
    order: {
      id: order.id, status: order.status, statusWord: merchandiseOrderStatusWords[order.status], receiptNumber: order.receiptNumber,
      paymentMethod: order.paymentMethod, paymentReference: order.paymentReference, paidAt: order.paidAt?.toISOString() ?? null,
    },
  };
}

function inputMethod(input: MerchandiseOrderActionInput) {
  return input.action === "MARK_PAID" ? input.method : null;
}
function inputReference(input: MerchandiseOrderActionInput) {
  return input.action === "MARK_PAID" && input.method !== "CASH" ? input.reference ?? null : null;
}
function inputReason(input: MerchandiseOrderActionInput) {
  if (input.action === "MARK_PAID") return input.note || null;
  return input.reason;
}

/** The next receipt number for the event. The advisory lock queues two receipts for one event; it is released with the transaction. */
export async function nextReceiptNumber(tx: Prisma.TransactionClient, eventId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`merchandise-receipt:${eventId}`}))`;
  const rows = await tx.$queryRaw<Array<{ max: number | null }>>`
    SELECT MAX(CAST(SUBSTRING("receiptNumber" FROM 3) AS INTEGER))::int AS "max"
    FROM "MerchandiseOrder"
    WHERE "eventId" = ${eventId} AND "receiptNumber" ~ '^M-[0-9]+$'
  `;
  return formatReceiptNumber((rows[0]?.max ?? 0) + 1);
}

const auditWords: Record<MerchandiseOrderActionValue, { action: string; summary: (receipt: string | null, method: string | null) => string }> = {
  MARK_PAID: { action: "MERCHANDISE_ORDER_MARKED_PAID", summary: (receipt, method) => `Recorded a ${method === "CARD_REFERENCE" ? "card (Square)" : (method ?? "").toLowerCase()} payment on a merchandise order (receipt ${receipt}).` },
  COMP: { action: "MERCHANDISE_ORDER_COMPED", summary: (receipt) => `Comped a merchandise order (receipt ${receipt}).` },
  CANCEL: { action: "MERCHANDISE_ORDER_CANCELLED", summary: () => "Cancelled an unpaid merchandise order." },
};

export async function applyMerchandiseOrderAction(
  eventId: string,
  orderId: string,
  actorUserId: string,
  input: MerchandiseOrderActionInput,
  now: Date = new Date(),
): Promise<MerchandiseOrderActionResult> {
  let messageId: string | null = null;
  const result = await getPrisma().$transaction(async (tx) => {
    // Scoped to the event: an order id from another event is the same as no order.
    const order = await tx.merchandiseOrder.findFirst({ where: { id: orderId, eventId }, select: orderSelect });
    if (!order) throw new MerchandiseOrderActionError("ORDER_NOT_FOUND", "That merchandise order was not found.", 404);

    const replay = await findReplay(tx, orderId, input);
    if (replay) return toResult(order, true);

    await assertEventOpenForMoney(tx, eventId, "staff");
    // The same order-row lock a card payment takes, so the two cannot both start.
    await tx.$queryRaw`SELECT "id" FROM "MerchandiseOrder" WHERE "id" = ${orderId} AND "eventId" = ${eventId} FOR UPDATE`;
    await assertNoCardPaymentInFlight(tx, eventId, orderId, now);

    const plan = planMerchandiseOrderTransition(input.action, order.status);
    if (!plan.ok) throw new MerchandiseOrderActionError(plan.code, plan.message, 409);

    const method = inputMethod(input);
    const reference = inputReference(input);
    const receiptNumber = input.action === "CANCEL" ? null : await nextReceiptNumber(tx, eventId);
    const data: Prisma.MerchandiseOrderUpdateManyMutationInput = { status: plan.to };
    if (receiptNumber) data.receiptNumber = receiptNumber;
    if (input.action === "MARK_PAID") Object.assign(data, { paymentMethod: method, paymentReference: reference, paidAt: now });

    const changed = await tx.merchandiseOrder.updateMany({ where: { id: orderId, eventId, status: order.status }, data });
    if (changed.count === 0) {
      // Someone else got there first. The same submission retried at the same moment is answered with its result.
      const latest = await tx.merchandiseOrder.findFirst({ where: { id: orderId, eventId }, select: orderSelect });
      if (latest && await findReplay(tx, orderId, input)) return toResult(latest, true);
      const retry = latest ? planMerchandiseOrderTransition(input.action, latest.status) : null;
      if (retry && !retry.ok) throw new MerchandiseOrderActionError(retry.code, retry.message, 409);
      throw new MerchandiseOrderActionError("ORDER_NOT_ACTIONABLE", "This order was changed by someone else. Reload the page to see its current state.", 409);
    }

    await tx.merchandiseOrderStatusChange.create({
      data: {
        orderId, eventId, fromStatus: order.status, toStatus: plan.to, actorUserId,
        action: input.action, reason: inputReason(input), paymentMethod: method, paymentReference: reference,
        amountCents: input.action === "MARK_PAID" ? order.totalCents : null, clientRequestId: input.clientRequestId,
      },
    });
    // No purchaser details and no free-text reason: the reason is kept on the status change, which staff can read.
    await writeAuditLog({
      eventId, actorUserId, action: auditWords[input.action].action, entityType: "MerchandiseOrder", entityId: orderId,
      summary: auditWords[input.action].summary(receiptNumber, method),
      metadata: {
        fromStatus: order.status, toStatus: plan.to, receiptNumber, method,
        amountCents: input.action === "MARK_PAID" ? order.totalCents : null, reasonProvided: Boolean(inputReason(input)),
      },
    }, tx);

    const updated: OrderRow = {
      id: orderId, status: plan.to, receiptNumber: receiptNumber ?? order.receiptNumber,
      paymentMethod: input.action === "MARK_PAID" ? method : order.paymentMethod,
      paymentReference: input.action === "MARK_PAID" ? reference : order.paymentReference,
      paidAt: input.action === "MARK_PAID" ? now : order.paidAt,
    };
    if (input.action !== "CANCEL" && order.registrationId && receiptNumber) {
      await queueReceipt(tx, { eventId, order, updated, receiptNumber, action: input.action, now });
    }
    if (input.action === "CANCEL" && input.emailReason) {
      const lines = await tx.merchandiseOrderLine.findMany({ where: { orderId, eventId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { productNameSnapshot: true, variantLabelSnapshot: true, quantity: true } });
      messageId = await queueEventDecisionEmail(tx, {
        eventId, registrationId: order.registrationId, buyer: purchaser((await tx.merchandiseOrder.findFirst({ where: { id: orderId, eventId }, select: { purchaserSnapshot: true } }))?.purchaserSnapshot),
        templateKey: "MERCHANDISE_ORDER_CANCELLED", heading: "Your merchandise order was cancelled",
        paragraphs: ["The event team cancelled your merchandise order.", lines.map((line) => `${line.quantity} x ${line.productNameSnapshot}${line.variantLabelSnapshot ? ` (${line.variantLabelSnapshot})` : ""}`).join("\n")], reason: input.reason,
        decisionKey: `merchandise-order-cancelled:${orderId}`, metadata: { merchandiseOrderId: orderId },
      });
    }
    return toResult(updated, false);
  });
  await deliverEventDecisionEmail(messageId);
  return result;
}

function purchaser(snapshot: Prisma.JsonValue | undefined) {
  const value = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot as Prisma.JsonObject : {};
  return typeof value.email === "string" ? { email: value.email, name: typeof value.name === "string" ? value.name : "" } : null;
}

/**
 * A Square card payment being confirmed (#147) owns the order until it resolves, so staff cannot also collect cash,
 * cancel it or swap a size under it. The caller has locked the order row.
 */
async function assertNoCardPaymentInFlight(tx: Prisma.TransactionClient, eventId: string, orderId: string, now: Date) {
  const inFlight = await tx.merchandiseCardPayment.findFirst({
    where: { orderId, eventId, status: { in: ["PROCESSING", "PENDING"] }, NOT: { status: "PROCESSING", providerPaymentId: null, lastRequestedAt: { lt: new Date(now.getTime() - staleMerchandisePaymentMs) } } },
    select: { id: true },
  });
  if (inFlight) throw new MerchandiseOrderActionError("ORDER_NOT_ACTIONABLE", "A card payment for this order is being confirmed. Wait for its result, then reload the page.", 409);
}

/** True when this submission already did its work. A different action, method or reference under the same id is refused. */
async function findReplay(tx: Prisma.TransactionClient, orderId: string, input: MerchandiseOrderActionInput) {
  const existing = await tx.merchandiseOrderStatusChange.findFirst({
    where: { orderId, clientRequestId: input.clientRequestId },
    select: { action: true, paymentMethod: true, paymentReference: true },
  });
  if (!existing) return false;
  if (existing.action !== input.action || existing.paymentMethod !== inputMethod(input) || existing.paymentReference !== inputReference(input)) {
    throw new MerchandiseOrderActionError("IDEMPOTENCY_CONFLICT", "That request was already used for a different change. Reload the page and try again.", 409);
  }
  return true;
}

async function queueReceipt(
  tx: Prisma.TransactionClient,
  input: { eventId: string; order: { id: string; registrationId: string | null; totalCents: number; feeCents: number; taxCents: number }; updated: OrderRow; receiptNumber: string; action: "MARK_PAID" | "COMP"; now: Date },
) {
  const [lines, event] = await Promise.all([
    tx.merchandiseOrderLine.findMany({ where: { orderId: input.order.id, eventId: input.eventId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { productNameSnapshot: true, variantLabelSnapshot: true, quantity: true, lineTotalCents: true } }),
    tx.event.findUnique({ where: { id: input.eventId }, select: { timezone: true } }),
  ]);
  const methodLine = merchandisePaymentMethodLine({ status: input.updated.status, method: input.updated.paymentMethod, reference: input.updated.paymentReference }) ?? "Recorded";
  await enqueueMerchandiseReceiptMessage(tx, {
    eventId: input.eventId,
    registrationId: input.order.registrationId!,
    orderId: input.order.id,
    action: input.action,
    merchandiseReceiptBlock: buildMerchandiseReceiptBlock({
      receiptNumber: input.receiptNumber,
      dateText: new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: event?.timezone || "UTC" }).format(input.now),
      lines: lines.map((line) => ({ productName: line.productNameSnapshot, variantLabel: line.variantLabelSnapshot, quantity: line.quantity, lineTotalCents: line.lineTotalCents })),
      feeCents: input.order.feeCents, taxCents: input.order.taxCents, totalCents: input.order.totalCents, methodLine, comped: input.updated.status === "COMPED",
    }),
  });
}

export type MerchandiseSizeChangeResult = { replayed: boolean; line: { id: string; variantId: string; variantLabel: string } };

/**
 * Moves one line of an unpaid (pending) order to another size of the same product, at the same price, tax and fee
 * terms, with a required reason. The order, then both size rows, are locked first, so a payment, a cancel or another
 * order for the last unit cannot slip in between the checks and the write.
 *
 * Stock is not a stored counter: units held are counted from the lines of pending, paid and comped orders. Moving the
 * line therefore releases the old size and takes the new one in the same write, and retrying the same submission
 * (same `clientRequestId`) returns the stored result without moving anything again. A paid or comped order is refused:
 * its line stays as it was sold. The caller (the route) checks who may do this.
 */
export async function changeMerchandiseOrderSize(
  eventId: string,
  orderId: string,
  actorUserId: string,
  input: MerchandiseSizeChangeInput,
): Promise<MerchandiseSizeChangeResult> {
  return getPrisma().$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "MerchandiseOrder" WHERE "id" = ${orderId} AND "eventId" = ${eventId} FOR UPDATE`;
    if (locked.length === 0) throw new MerchandiseOrderActionError("ORDER_NOT_FOUND", "That merchandise order was not found.", 404);
    const order = await tx.merchandiseOrder.findFirst({ where: { id: orderId, eventId }, select: { id: true, status: true, lines: { where: { eventId }, select: { id: true, productId: true, variantId: true, productNameSnapshot: true, variantLabelSnapshot: true, quantity: true, unitPriceCentsSnapshot: true, taxTreatmentSnapshot: true, feePolicySnapshot: true } } } });
    if (!order) throw new MerchandiseOrderActionError("ORDER_NOT_FOUND", "That merchandise order was not found.", 404);
    const line = order.lines.find((candidate) => candidate.id === input.lineId);

    const existing = await tx.merchandiseOrderStatusChange.findFirst({ where: { orderId, clientRequestId: input.clientRequestId }, select: { action: true, lineId: true, toVariantId: true } });
    if (existing) {
      if (existing.action !== "CHANGE_SIZE" || existing.lineId !== input.lineId || existing.toVariantId !== input.variantId) {
        throw new MerchandiseOrderActionError("IDEMPOTENCY_CONFLICT", "That request was already used for a different change. Reload the page and try again.", 409);
      }
      const done = await tx.merchandiseProductVariant.findUnique({ where: { id: input.variantId }, select: { label: true } });
      return { replayed: true, line: { id: input.lineId, variantId: input.variantId, variantLabel: done?.label ?? "" } };
    }

    await assertEventOpenForMoney(tx, eventId, "staff");
    await assertNoCardPaymentInFlight(tx, eventId, orderId, new Date());
    const plan = planMerchandiseSizeChange(order.status);
    if (!plan.ok) throw new MerchandiseOrderActionError(plan.code, plan.message, 409);
    if (!line || !line.productId) throw new MerchandiseOrderActionError("LINE_NOT_FOUND", "That item is not on this order.", 404);
    if (line.variantId === input.variantId) throw new MerchandiseOrderActionError("SIZE_UNCHANGED", "The order already has that size.", 409);
    if (order.lines.some((other) => other.id !== line.id && other.variantId === input.variantId)) {
      throw new MerchandiseOrderActionError("SIZE_NOT_AVAILABLE", "This order already has that size. Each size can be on an order once.", 409);
    }

    // Both size rows are locked in a fixed order, the same way registration orders lock them, so two changes cannot deadlock.
    const lockIds = [...new Set([input.variantId, ...(line.variantId ? [line.variantId] : [])])].sort();
    await tx.$queryRaw(Prisma.sql`SELECT v."id" FROM "MerchandiseProductVariant" v JOIN "MerchandiseProduct" p ON p."id" = v."productId" WHERE v."id" IN (${Prisma.join(lockIds)}) AND p."eventId" = ${eventId} ORDER BY v."id" FOR UPDATE OF v`);
    const target = await tx.merchandiseProductVariant.findFirst({
      where: { id: input.variantId, productId: line.productId, isEnabled: true, isArchived: false, product: { eventId, isEnabled: true, isArchived: false } },
      select: { id: true, label: true, availability: { where: { isActive: true }, select: { id: true, priceCents: true, taxTreatment: true, feePolicy: true, inventoryPolicy: true, inventoryQuantity: true, minQuantity: true, maxQuantity: true } } },
    });
    const availability = target?.availability[0];
    if (!target || !availability) throw new MerchandiseOrderActionError("SIZE_NOT_AVAILABLE", "That size is not offered for this product.", 409);
    if (availability.priceCents !== line.unitPriceCentsSnapshot || availability.taxTreatment !== line.taxTreatmentSnapshot || availability.feePolicy !== line.feePolicySnapshot) {
      throw new MerchandiseOrderActionError("SIZE_PRICE_DIFFERS", "That size is sold on different price terms, so it can't be swapped in here. Prices are changed separately.", 409);
    }
    if (line.quantity < availability.minQuantity || (availability.maxQuantity !== null && line.quantity > availability.maxQuantity)) {
      throw new MerchandiseOrderActionError("SIZE_NOT_AVAILABLE", "That size can't be ordered in this quantity.", 409);
    }
    if (availability.inventoryPolicy === "TRACKED") {
      const sold = (await soldByVariant(tx, [target.id])).get(target.id) ?? 0;
      if ((availability.inventoryQuantity ?? 0) - sold < line.quantity) throw new MerchandiseOrderActionError("SIZE_SOLD_OUT", "There isn't enough of that size left.", 409);
    }

    await tx.merchandiseOrderLine.update({ where: { id: line.id }, data: { variantId: target.id, variantLabelSnapshot: target.label, availabilityId: availability.id } });
    await tx.merchandiseOrderStatusChange.create({
      data: {
        orderId, eventId, fromStatus: order.status, toStatus: order.status, actorUserId, action: "CHANGE_SIZE", clientRequestId: input.clientRequestId, lineId: line.id, fromVariantId: line.variantId, toVariantId: target.id,
        reason: sizeChangeHistoryText({ productName: line.productNameSnapshot, from: line.variantLabelSnapshot, to: target.label, reason: input.reason }),
      },
    });
    // Ids only: no purchaser details and no free-text reason (the reason is kept on the order history).
    await writeAuditLog({
      eventId, actorUserId, action: "MERCHANDISE_ORDER_SIZE_CHANGED", entityType: "MerchandiseOrder", entityId: orderId,
      summary: "Changed the size on an unpaid merchandise order.",
      metadata: { lineId: line.id, fromVariantId: line.variantId, toVariantId: target.id, quantity: line.quantity, status: order.status, reasonProvided: true },
    }, tx);
    return { replayed: false, line: { id: line.id, variantId: target.id, variantLabel: target.label } };
  });
}
