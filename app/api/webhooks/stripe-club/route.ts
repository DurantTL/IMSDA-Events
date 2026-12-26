
import { readBodyWithLimit } from "@/modules/access/request-body-limits";
import { after } from "next/server";
import { z } from "zod";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { finishAutopaySetups } from "@/modules/club-payments/autopay-setup";
import { alertClubPaymentNeedsReview, alertClubRefundNeedsReview } from "@/modules/club-payments/charge-alerts";
import { ClubRefundAwaitingPaymentError, processClubCardWebhook } from "@/modules/club-payments/charge-webhook";
import { parseStripeClubWebhook, verifyStripeSignature } from "@/modules/club-payments/stripe-club-webhook";
import { getStripeConnectConfiguration } from "@/modules/club-payments/stripe-connect-config";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { dispatchAlerts } from "@/modules/operations/alerting";
import { squareWebhookPayloadHash } from "@/modules/payments/square-domain";

export const runtime = "nodejs";

/**
 * Payment and refund events from the clubs' own Stripe accounts (#2096), sent by the conference's Stripe platform for its
 * connected accounts and signed with the endpoint's signing secret. Like the Square club webhook, this is the only thing
 * that can mark a club charge paid, and it is separate from the conference's own payment webhook, which is unchanged. The
 * signature is checked on the raw body (with a five minute window) before anything is read, and the rules that decide what an
 * event means are the shared ones in `processClubCardWebhook`.
 */
const maximumWebhookBytes = 1_024 * 1_024;
const REFUND_ALERT_AFTER_MS = 60 * 60 * 1000;
const noStoreHeaders = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: noStoreHeaders });
}

async function postHandler(request: Request) {
  const configuration = getStripeConnectConfiguration();
  if (!configuration.webhookConfigured) {
    return json({ error: "STRIPE_CLUB_WEBHOOK_NOT_CONFIGURED", message: "Club payment webhook verification is not configured." }, 503);
  }
  if (Number(request.headers.get("content-length") ?? 0) > maximumWebhookBytes) return json({ error: "WEBHOOK_TOO_LARGE" }, 413);
  let rawBody: string | null;
  try {
    rawBody = await readBodyWithLimit(request, maximumWebhookBytes);
  } catch {
    return json({ error: "WEBHOOK_BODY_UNREADABLE" }, 400);
  }
  if (rawBody === null) return json({ error: "WEBHOOK_TOO_LARGE" }, 413);

  if (!verifyStripeSignature({ rawBody, header: request.headers.get("stripe-signature") ?? "", secret: configuration.webhookSecret })) {
    await dispatchAlerts([{
      key: "system.club-payments.stripe-webhook-rejected",
      severity: "URGENT",
      group: "site-health",
      summary: "A club Stripe webhook failed signature verification",
      detail: "Confirm STRIPE_CONNECT_WEBHOOK_SECRET matches the signing secret of the Stripe endpoint for connected accounts exactly. Until it does, no club Stripe payment is being confirmed.",
    }]).catch(() => undefined);
    return json({ error: "INVALID_STRIPE_SIGNATURE" }, 403);
  }

  try {
    const { event, livemode } = parseStripeClubWebhook(JSON.parse(rawBody));
    // An event from the other mode (a live event while this site is in test mode, or the reverse) is never applied.
    // An event that does not say which mode it is from is treated as a mismatch too.
    if (livemode !== (configuration.mode === "live")) return json({ received: true, outcome: "IGNORED" }, 200);
    const result = await processClubCardWebhook(event, squareWebhookPayloadHash(rawBody), new Date(), { retryRefundBeforePayment: true });
    if (result.receiptMessageId) {
      const messageId = result.receiptMessageId;
      after(async () => {
        try {
          await processAccountEmailQueue({ messageIds: [messageId], limit: 1 });
        } catch (error) {
          // The outbox sweep retries it; the payment is already recorded.
          logError("A club payment receipt was queued but not delivered after the response.", error, { messageId });
        }
      });
    }
    if (result.paidAttemptId) {
      const attemptId = result.paidAttemptId;
      after(async () => {
        try {
          await finishAutopaySetups({ attemptId });
        } catch (error) {
          // The outbox sweep tries again; the payment is already recorded.
          logError("Setting up automatic charges failed after a payment was confirmed.", error, { attemptId });
        }
      });
    }
    if (result.review) await alertClubPaymentNeedsReview(result.review);
    return json({ received: true, outcome: result.outcome }, 200);
  } catch (error) {
    if (error instanceof ClubRefundAwaitingPaymentError) {
      // Nothing was recorded. Stripe sends the refund again, by which time the paid event has normally been applied. A completed
      // refund that is still unmatched after an hour is raised to staff, once per refund.
      if (error.completed && Date.now() - error.occurredAt.getTime() > REFUND_ALERT_AFTER_MS) await alertClubRefundNeedsReview(error.refundId);
      return json({ error: "REFUND_AWAITING_PAYMENT" }, 503);
    }
    if (error instanceof SyntaxError || error instanceof z.ZodError) {
      return json({ error: "INVALID_STRIPE_WEBHOOK", message: "The signed webhook payload is invalid." }, 400);
    }
    logError("Club Stripe webhook processing failed.", error);
    return json({ error: "STRIPE_CLUB_WEBHOOK_FAILED" }, 500);
  }
}

export const POST = withRequestContext(postHandler);
