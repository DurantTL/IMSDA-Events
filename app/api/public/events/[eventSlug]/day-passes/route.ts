import { z } from "zod";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { readBodyWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { dayPassPublicOrderSchema } from "@/modules/day-passes/domain";
import { createDayPassOrder, DayPassError, dayPassOrderExists } from "@/modules/day-passes/repository";
import { EventClosedError } from "@/modules/events/money-lock";
import { countPublicMetric } from "@/modules/public-metrics/record";
import { applyRateLimitHeaders, mergeRateLimitOutcomes, type RateLimitOutcome } from "@/modules/rate-limit/domain";
import { checkDayPassAttemptRateLimit, reserveDayPassPlacedOrder } from "@/modules/rate-limit/service";
import { requireTurnstile, TURNSTILE_ACTIONS } from "@/modules/security/turnstile";

const maximumBodyBytes = 16 * 1024;
const noStoreHeaders = { "Cache-Control": "no-store" };

/** "about 7 minutes" from the longest wait among the refusing limits. */
function waitWords(outcome: RateLimitOutcome) {
  const seconds = Math.max(1, ...outcome.decisions.filter((decision) => !decision.allowed).map((decision) => decision.resetAfterSeconds));
  const minutes = Math.ceil(seconds / 60);
  return minutes <= 1 ? "about a minute" : `about ${minutes} minutes`;
}

type Context = { params: Promise<{ eventSlug: string }> };

/**
 * Places an unpaid day pass order. Anonymous by design, so it is same-origin only, rate limited, size capped, behind the
 * security check and a honeypot. The buyer gives a name, an email and quantities; every rule (module on, a hold time set,
 * the pass on sale, stock) is the server's, and nothing here takes money.
 */
async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  let rateLimit: RateLimitOutcome | undefined;
  const respond = (response: Response) => (rateLimit ? applyRateLimitHeaders(response, rateLimit) : response);
  try {
    const { eventSlug } = await context.params;
    rateLimit = await checkDayPassAttemptRateLimit(request, eventSlug);
    if (!rateLimit.allowed) return respond(Response.json({ error: "RATE_LIMITED", message: `Too many attempts. Try again in ${waitWords(rateLimit)}.` }, { status: 429, headers: noStoreHeaders }));
    const body = await readBodyWithLimit(request, maximumBodyBytes);
    if (body === null) return respond(Response.json({ error: "REQUEST_TOO_LARGE", message: "This request is too large." }, { status: 413, headers: noStoreHeaders }));
    const input = dayPassPublicOrderSchema.parse(JSON.parse(body));
    const securityCheckFailure = await requireTurnstile(request, { action: TURNSTILE_ACTIONS.registration, fallback: { kind: "public-form", email: input.buyerEmail } });
    if (securityCheckFailure) return respond(securityCheckFailure);
    // A retry of an order already placed is answered without using a slot. Otherwise a slot is reserved first (one atomic
    // step) and given back if the order is not placed. A fault in the limit store never fails an order.
    const retry = await dayPassOrderExists(eventSlug, input.clientRequestId);
    let release: (() => Promise<void>) | null = null;
    if (!retry) {
      try {
        const reservation = await reserveDayPassPlacedOrder(request, eventSlug);
        rateLimit = mergeRateLimitOutcomes(rateLimit, reservation.outcome);
        if (!reservation.outcome.allowed) return respond(Response.json({ error: "RATE_LIMITED", message: `You have placed several orders from this connection. Try again in ${waitWords(reservation.outcome)}, or contact the office.` }, { status: 429, headers: noStoreHeaders }));
        release = reservation.release;
      } catch (limitError) {
        logError("Unable to reserve a day pass order slot", limitError);
      }
    }
    let confirmation;
    try {
      confirmation = await createDayPassOrder(eventSlug, input);
    } catch (error) {
      await release?.();
      throw error;
    }
    if (confirmation.replayed) await release?.();
    // A placed order counts as a completed registration, by event only; a resent one was counted the first time (#111).
    else countPublicMetric(request, "REGISTRATION_COMPLETE", eventSlug);
    return respond(Response.json({ confirmation }, { status: confirmation.replayed ? 200 : 201, headers: noStoreHeaders }));
  } catch (error) {
    if (error instanceof z.ZodError) return respond(Response.json({ error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "Check the form and try again." }, { status: 400, headers: noStoreHeaders }));
    if (error instanceof SyntaxError) return respond(Response.json({ error: "INVALID_REQUEST", message: "Check the form and try again." }, { status: 400, headers: noStoreHeaders }));
    if (error instanceof DayPassError || error instanceof EventClosedError) return respond(Response.json({ error: error.code, message: error.message }, { status: error.status, headers: noStoreHeaders }));
    logError("Unable to place a day pass order", error);
    return respond(Response.json({ error: "DAY_PASS_ORDER_FAILED", message: "Your order could not be placed. Try again." }, { status: 500, headers: noStoreHeaders }));
  }
}

export const POST = withRequestContext(postHandler);
