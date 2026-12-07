import "server-only";

import { getPrisma } from "@/lib/prisma";
import { logWarn } from "@/lib/logger";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { getClubCardProcessor, type ClubCardPaymentResult, type ClubCardProcessor } from "@/modules/club-payments/card-adapter";
import { applyLookedUpPayment } from "@/modules/club-payments/charge-lookup-apply";
import { CARD_PAYMENTS_FEATURE_KEY } from "@/modules/club-payments/domain";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { SquareAdapterError } from "@/modules/payments/square-http";

/**
 * Takes the money for a PayPal order the payer approved (#2102), on the server. It runs when the payer comes back from PayPal,
 * when PayPal says the order was approved, and when a payer reopens a pay link whose order is already approved; all three are
 * the same call, and PayPal answers a repeat of it (same request id) with the same capture, so the money is taken once.
 *
 * What it guarantees:
 * - Only the attempt's own order is captured: the order id must be the one stored on a PayPal attempt that is still open.
 * - Only for a club whose connection is still approved with the feature on, checked again right before the call. A paused or
 *   disconnected club's open order is closed here and never captured: PayPal has no way to cancel an order, so this is how an
 *   order of a switched-off club ends.
 * - The result is applied by the same code the webhook uses (`applyLookedUpPayment`), so merchant, amount and currency are
 *   checked exactly the same way and a payment is counted once, whichever of the return, the webhook or a lookup gets there first.
 */
export type PayPalCaptureOutcome = "PAID" | "CONFIRMING" | "NOT_APPROVED" | "FAILED" | "UNAVAILABLE" | "UNKNOWN";

type Deps = { processor?: ClubCardProcessor | null; now?: Date };

export async function capturePayPalOrder(input: { attemptId: string; orderId: string }, deps: Deps = {}): Promise<PayPalCaptureOutcome> {
  const now = deps.now ?? new Date();
  const prisma = getPrisma();
  const attempt = await prisma.clubCardPaymentAttempt.findUnique({
    where: { id: input.attemptId },
    select: {
      id: true,
      provider: true,
      status: true,
      organizationId: true,
      connectionId: true,
      providerAccountId: true,
      providerLocationId: true,
      providerPaymentId: true,
      providerStatus: true,
      providerIdempotencyKey: true,
    },
  });
  if (!attempt || attempt.provider !== "PAYPAL") return "UNKNOWN";
  const processor = deps.processor === undefined ? getClubCardProcessor("PAYPAL") : deps.processor;
  // The order the payer came back with must be this attempt's own before any outcome is given. While the order is what the attempt
  // stores that is a plain comparison; once it stores the capture instead (paid, or a pending capture), PayPal is asked for the
  // order, as the church, and the order must name this attempt.
  const storedPaymentId = attempt.providerPaymentId;
  if (!storedPaymentId) return "UNKNOWN";
  const tokenIsStored = storedPaymentId === input.orderId;
  // The stored id is an order only while the attempt is still open or approved. After that (a pending capture, a paid one) it is
  // a capture id, and a capture id is never sent to the capture call, whatever the return address carries.
  const storedIsOrder = attempt.providerStatus === "OPEN" || attempt.providerStatus === "APPROVED";
  if (!tokenIsStored) {
    if (!processor) return "UNKNOWN";
    try {
      const order = await processor.getPayment({ accessToken: "", paymentId: input.orderId, accountId: attempt.providerAccountId });
      if (order.referenceId !== attempt.id) return "UNKNOWN";
    } catch (error) {
      return error instanceof SquareAdapterError && error.retryable ? "CONFIRMING" : "UNKNOWN";
    }
  }
  // Once paid, the attempt knows its capture rather than its order, so a repeat visit to the return address (a refresh, a second
  // tab, or the webhook getting there first) is answered from what is stored.
  if (attempt.status === "SUCCEEDED") return "PAID";
  if (attempt.status !== "PROCESSING") return "FAILED";
  if (!tokenIsStored || !storedIsOrder) {
    // A capture is already pending (or the stored id is not known to be an order): read what it became rather than capturing.
    if (!processor) return "CONFIRMING";
    try {
      const payment = await processor.getPayment({ accessToken: "", paymentId: storedPaymentId, accountId: attempt.providerAccountId });
      await applyLookedUpPayment(attempt, payment, now);
    } catch {
      return "CONFIRMING";
    }
    const settled = await prisma.clubCardPaymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } });
    if (settled?.status === "SUCCEEDED") return "PAID";
    return settled?.status === "FAILED" || settled?.status === "CANCELED" ? "FAILED" : "CONFIRMING";
  }

  const connection = await prisma.clubPaymentConnection.findUnique({
    where: { id: attempt.connectionId },
    select: { status: true, providerAccountId: true },
  });
  const featureOn = await isClubFeatureEnabled(attempt.organizationId, CARD_PAYMENTS_FEATURE_KEY);
  const club = await prisma.organization.count({ where: { id: attempt.organizationId, ...conferenceClubWhere() } });
  const stillOk = connection !== null && club === 1 && featureOn && connection.status === "APPROVED" && connection.providerAccountId === attempt.providerAccountId;
  if (!stillOk) {
    await closeAttempt(attempt.id, "CONNECTION_UNAVAILABLE", now, input.orderId);
    return "UNAVAILABLE";
  }
  if (!processor?.capturePayment) return "CONFIRMING";

  let result: ClubCardPaymentResult;
  try {
    result = await processor.capturePayment({ paymentId: input.orderId, accountId: attempt.providerAccountId, idempotencyKey: `${attempt.providerIdempotencyKey}:capture` });
  } catch (error) {
    if (!(error instanceof SquareAdapterError) || error.retryable) return "CONFIRMING";
    if (error.providerCode === "ORDER_ALREADY_CAPTURED") {
      // Someone else (the webhook, another tab) took it first: read what it became.
      try {
        result = await processor.getPayment({ accessToken: "", paymentId: input.orderId, accountId: attempt.providerAccountId });
      } catch {
        return "CONFIRMING";
      }
    } else if (error.providerCode === "ORDER_NOT_APPROVED" || error.providerCode === "PAYER_ACTION_REQUIRED") {
      // The payer has not said yes on PayPal's page. The order stays open and can be continued from the pay link.
      return "NOT_APPROVED";
    } else if (error.providerCode === "RESOURCE_NOT_FOUND" || error.providerCode === "INVALID_RESOURCE_ID") {
      // PayPal not knowing the id is not proof that nothing is owed: the attempt stays open and is looked at again.
      return "CONFIRMING";
    } else if (!DEFINITE_REFUSAL_CODES.has(error.providerCode ?? "")) {
      // Anything we do not know to be a plain refusal (for example another capture still running) is looked at again, never closed.
      return "CONFIRMING";
    } else {
      logWarn("PayPal refused to capture a club order", { attemptId: attempt.id, providerCode: error.providerCode ?? "NONE" });
      await closeAttempt(attempt.id, error.providerCode ?? "REJECTED", now, input.orderId);
      return "FAILED";
    }
  }
  if (result.id !== input.orderId || result.referenceId !== attempt.id) {
    logWarn("A PayPal capture did not match its attempt", { attemptId: attempt.id });
    return "CONFIRMING";
  }
  await applyLookedUpPayment(attempt, result, now);
  const after = await prisma.clubCardPaymentAttempt.findUnique({ where: { id: attempt.id }, select: { status: true } });
  if (after?.status === "SUCCEEDED") return "PAID";
  if (result.status === "FAILED" || result.status === "CANCELED" || after?.status === "FAILED" || after?.status === "CANCELED") return "FAILED";
  return "CONFIRMING";
}

/** PayPal answers that definitely mean no money moved. */
const DEFINITE_REFUSAL_CODES = new Set(["INSTRUMENT_DECLINED", "PAYER_CANNOT_PAY", "TRANSACTION_REFUSED", "PERMISSION_DENIED", "NOT_AUTHORIZED", "AUTHORIZATION_ERROR"]);

/** Ends an open attempt without taking money, freeing the charge. Never undoes one that was paid. */
async function closeAttempt(attemptId: string, code: string, now: Date, orderId: string) {
  await getPrisma().clubCardPaymentAttempt.updateMany({
    // Only while the attempt still holds the un-captured order, so a capture stored in the meantime is never undone.
    where: { id: attemptId, status: "PROCESSING", providerPaymentId: orderId, providerStatus: { in: ["OPEN", "APPROVED"] } },
    data: { status: "FAILED", activeChargeKey: null, failureCode: code, failureMessage: "The payment was not taken.", completedAt: now, payerEmail: null },
  });
}
