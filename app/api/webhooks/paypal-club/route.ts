
import { readBodyWithLimit } from "@/modules/access/request-body-limits";
import { after } from "next/server";
import { z } from "zod";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { alertClubPaymentNeedsReview, alertClubRefundNeedsReview } from "@/modules/club-payments/charge-alerts";
import { ClubRefundAwaitingPaymentError, processClubCardWebhook } from "@/modules/club-payments/charge-webhook";
import { createPayPalClient } from "@/modules/club-payments/paypal-api";
import { capturePayPalOrder } from "@/modules/club-payments/paypal-capture";
import { parsePayPalClubWebhook, verifyPayPalWebhook } from "@/modules/club-payments/paypal-club-webhook";
import { resolveMissingMerchant } from "@/modules/club-payments/paypal-merchant";
import { getPayPalPartnerConfiguration } from "@/modules/club-payments/paypal-partner-config";
import { ClubPaymentProviderError } from "@/modules/club-payments/provider";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { dispatchAlerts } from "@/modules/operations/alerting";
import { squareWebhookPayloadHash } from "@/modules/payments/square-domain";

export const runtime = "nodejs";

/**
 * Payment and refund events from the clubs' own PayPal accounts (#2102), sent by the conference's PayPal partner app and
 * checked with PayPal's own verify-webhook-signature service against the endpoint's webhook id before anything is read. Like
 * the Square and Stripe club webhooks, a completed capture here (or the server-side capture on the payer's return) is the only
 * thing that can mark a club charge paid, and it is separate from the conference's own payment webhook, which is unchanged.
 * The rules that decide what an event means are the shared ones in `processClubCardWebhook`.
 */
const maximumWebhookBytes = 1_024 * 1_024;
const REFUND_ALERT_AFTER_MS = 60 * 60 * 1000;
const noStoreHeaders = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

// One client for the process, so the platform's sign-in token is reused until it nears its end.
const client = createPayPalClient((...args) => fetch(...args), getPayPalPartnerConfiguration);

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: noStoreHeaders });
}

async function postHandler(request: Request) {
  const configuration = getPayPalPartnerConfiguration();
  if (!configuration.webhookConfigured) {
    return json({ error: "PAYPAL_CLUB_WEBHOOK_NOT_CONFIGURED", message: "Club payment webhook verification is not configured." }, 503);
  }
  if (Number(request.headers.get("content-length") ?? 0) > maximumWebhookBytes) return json({ error: "WEBHOOK_TOO_LARGE" }, 413);
  let rawBody: string | null;
  try {
    rawBody = await readBodyWithLimit(request, maximumWebhookBytes);
  } catch {
    return json({ error: "WEBHOOK_BODY_UNREADABLE" }, 400);
  }
  if (rawBody === null) return json({ error: "WEBHOOK_TOO_LARGE" }, 413);

  let verified: boolean;
  try {
    verified = await verifyPayPalWebhook({ rawBody, headers: request.headers, client, configuration });
  } catch (error) {
    // PayPal could not be asked: nothing was read or applied, and PayPal sends the event again.
    if (error instanceof ClubPaymentProviderError) {
      // A refused sign-in is not a passing outage: staff are told, and PayPal still sends the event again.
      if (error.code === "REJECTED") {
        await dispatchAlerts([{
          key: "system.club-payments.paypal-credentials-rejected",
          severity: "URGENT",
          group: "site-health",
          summary: "PayPal refused the conference's club payment sign-in",
          detail: "Confirm PAYPAL_PARTNER_CLIENT_ID and PAYPAL_PARTNER_CLIENT_SECRET are the live or sandbox pair that matches PAYPAL_PARTNER_ENVIRONMENT. Until they are, no club PayPal payment is being confirmed.",
        }]).catch(() => undefined);
      }
      return json({ error: "PAYPAL_VERIFICATION_UNAVAILABLE" }, 503);
    }
    logError("Club PayPal webhook verification failed.", error);
    return json({ error: "PAYPAL_CLUB_WEBHOOK_FAILED" }, 500);
  }
  if (!verified) {
    await dispatchAlerts([{
      key: "system.club-payments.paypal-webhook-rejected",
      severity: "URGENT",
      group: "site-health",
      summary: "A club PayPal webhook failed verification",
      detail: "Confirm PAYPAL_PARTNER_WEBHOOK_ID is the id of the PayPal webhook for this exact address, in the same environment (sandbox or live) as the platform credentials. Until it is, no club PayPal payment is being confirmed.",
    }]).catch(() => undefined);
    return json({ error: "INVALID_PAYPAL_SIGNATURE" }, 403);
  }

  try {
    const parsed = parsePayPalClubWebhook(JSON.parse(rawBody));
    // An event from the other environment (a sandbox event while this site is live, or the reverse) is never applied.
    if (parsed.environment !== null && parsed.environment !== configuration.mode) return json({ received: true, outcome: "IGNORED" }, 200);
    await resolveMissingMerchant(parsed);
    const { event } = parsed;
    const result = await processClubCardWebhook(event, squareWebhookPayloadHash(rawBody), new Date(), { retryRefundBeforePayment: "PAYPAL" });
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
    if (result.review) await alertClubPaymentNeedsReview(result.review);
    // The payer approved the order: take the money now, in case they never came back to this site. The same capture also
    // runs on their return, and PayPal answers a repeat with the same result.
    if (parsed.approvedOrderId && event.payment?.referenceId && result.outcome === "PROGRESS") {
      await capturePayPalOrder({ attemptId: event.payment.referenceId, orderId: parsed.approvedOrderId }).catch((error: unknown) => {
        logError("A club PayPal order could not be captured after approval.", error);
      });
    }
    return json({ received: true, outcome: result.outcome }, 200);
  } catch (error) {
    if (error instanceof ClubRefundAwaitingPaymentError) {
      // Nothing was recorded. PayPal sends the refund again, by which time the paid event has normally been applied. A completed
      // refund that is still unmatched after an hour is raised to staff, once per refund.
      if (error.completed && Date.now() - error.occurredAt.getTime() > REFUND_ALERT_AFTER_MS) await alertClubRefundNeedsReview(error.refundId);
      return json({ error: "REFUND_AWAITING_PAYMENT" }, 503);
    }
    if (error instanceof SyntaxError || error instanceof z.ZodError) {
      return json({ error: "INVALID_PAYPAL_WEBHOOK", message: "The signed webhook payload is invalid." }, 400);
    }
    logError("Club PayPal webhook processing failed.", error);
    return json({ error: "PAYPAL_CLUB_WEBHOOK_FAILED" }, 500);
  }
}

export const POST = withRequestContext(postHandler);
