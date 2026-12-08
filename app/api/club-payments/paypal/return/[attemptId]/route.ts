import { withRequestContext } from "@/lib/request-context";
import { checkClubChargePayRateLimit } from "@/modules/rate-limit/service";
import { capturePayPalOrder, type PayPalCaptureOutcome } from "@/modules/club-payments/paypal-capture";

/**
 * Where PayPal sends a payer back to after the approval page (#2102), keyed by the attempt so the payer's private pay link never
 * travels through PayPal. The order PayPal names (`token`) must be the one stored on that attempt; it is then captured on the
 * server (`capturePayPalOrder`) and the payer is sent to a short result page. Nothing here marks a charge paid by itself: the
 * capture goes through the same checks and the same once-only rules as the signed webhook, which reports the same payment.
 * A payer who cancelled is simply told so; the order stays open and the pay link offers to continue it.
 */
const RESULT_PATH = "/pay/club/paypal-return";

const words: Record<PayPalCaptureOutcome, string> = {
  PAID: "paid",
  CONFIRMING: "confirming",
  NOT_APPROVED: "canceled",
  FAILED: "failed",
  UNAVAILABLE: "unavailable",
  UNKNOWN: "unknown",
};

function back(outcome: string) {
  return new Response(null, { status: 303, headers: { location: `${RESULT_PATH}?outcome=${outcome}`, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

async function getHandler(request: Request, context: { params: Promise<{ attemptId: string }> }) {
  const { attemptId } = await context.params;
  const params = new URL(request.url).searchParams;
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(attemptId)) return back("unknown");
  if (params.get("canceled")) return back("canceled");
  const orderId = params.get("token") ?? "";
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(orderId)) return back("unknown");
  try {
    // The attempt stands in for the pay link's token here (that link never travels through PayPal), so a payer cannot be hammered or guessed at.
    const rateLimit = await checkClubChargePayRateLimit(request, attemptId, "paypal-return");
    if (!rateLimit.allowed) return back("confirming");
    return back(words[await capturePayPalOrder({ attemptId, orderId })]);
  } catch {
    // The payer is told it is being confirmed: the signed webhook or the next visit to the pay link settles it.
    return back("confirming");
  }
}

export const GET = withRequestContext(getHandler);
