
import { readBodyWithLimit } from "@/modules/access/request-body-limits";
import { after } from "next/server";
import { z } from "zod";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { parseClubWebhook } from "@/modules/club-payments/charge-domain";
import { processClubCardWebhook } from "@/modules/club-payments/charge-webhook";
import { getSquareClubWebhookConfiguration } from "@/modules/club-payments/square-club-webhook-config";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { finishAutopaySetups } from "@/modules/club-payments/autopay-setup";
import { alertClubPaymentNeedsReview } from "@/modules/club-payments/charge-alerts";
import { dispatchAlerts } from "@/modules/operations/alerting";
import { squareWebhookPayloadHash, verifySquareWebhookSignature } from "@/modules/payments/square-domain";

export const runtime = "nodejs";

/**
 * Payment events from the clubs' own Square accounts (#2094), signed by the conference's Square developer app. This is the
 * only thing that can mark a club charge paid. It is separate from the conference account's webhook
 * (`/api/webhooks/square`), which is unchanged. The signature is checked on the raw body before anything is read.
 */
const maximumWebhookBytes = 1_024 * 1_024;
const noStoreHeaders = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: noStoreHeaders });
}

async function postHandler(request: Request) {
  const configuration = getSquareClubWebhookConfiguration();
  if (!configuration.configured) {
    return json({ error: "SQUARE_CLUB_WEBHOOK_NOT_CONFIGURED", message: "Club payment webhook verification is not configured." }, 503);
  }
  if (Number(request.headers.get("content-length") ?? 0) > maximumWebhookBytes) return json({ error: "WEBHOOK_TOO_LARGE" }, 413);
  let rawBody: string | null;
  try {
    rawBody = await readBodyWithLimit(request, maximumWebhookBytes);
  } catch {
    return json({ error: "WEBHOOK_BODY_UNREADABLE" }, 400);
  }
  if (rawBody === null) return json({ error: "WEBHOOK_TOO_LARGE" }, 413);

  if (!verifySquareWebhookSignature({
    rawBody,
    notificationUrl: configuration.notificationUrl,
    signatureKey: configuration.signatureKey,
    signatureHeader: request.headers.get("x-square-hmacsha256-signature") ?? "",
  })) {
    await dispatchAlerts([{
      key: "system.club-payments.webhook-rejected",
      severity: "URGENT",
      group: "site-health",
      summary: "A club payment webhook failed signature verification",
      detail: "Confirm SQUARE_OAUTH_WEBHOOK_SIGNATURE_KEY and SQUARE_OAUTH_WEBHOOK_NOTIFICATION_URL match Square exactly. Until they do, no club card payment is being confirmed.",
    }]).catch(() => undefined);
    return json({ error: "INVALID_SQUARE_SIGNATURE" }, 403);
  }

  try {
    const event = parseClubWebhook(JSON.parse(rawBody));
    const result = await processClubCardWebhook(event, squareWebhookPayloadHash(rawBody));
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
    if (error instanceof SyntaxError || error instanceof z.ZodError) {
      return json({ error: "INVALID_SQUARE_WEBHOOK", message: "The signed webhook payload is invalid." }, 400);
    }
    logError("Club payment webhook processing failed.", error);
    return json({ error: "SQUARE_CLUB_WEBHOOK_FAILED" }, 500);
  }
}

export const POST = withRequestContext(postHandler);
