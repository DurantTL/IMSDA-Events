import { withRequestContext } from "@/lib/request-context";
import { readBodyWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubChargeApiError } from "@/modules/club-payments/charge-api-errors";
import { payClubChargeSchema, squarePayClubChargeSchema } from "@/modules/club-payments/charge-domain";
import { loadClubChargeProvider, readPublicClubChargeStatus, startClubCardPayment } from "@/modules/club-payments/charge-checkout";
import { applyRateLimitHeaders, type RateLimitOutcome } from "@/modules/rate-limit/domain";
import { checkClubChargePayRateLimit } from "@/modules/rate-limit/service";

/**
 * A club charge's private pay link API (#2094): no account, only the token. An unknown, replaced or malformed token gets
 * the same 404. GET is the small status the page polls after paying; POST sends a request key and the receipt address (and, for Square, its one-time card token), and never an amount: the server works the amount out. A card is never confirmed here: only the signed
 * webhook marks a charge paid.
 */
const maximumBodyBytes = 8_000;
const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

type RouteContext = { params: Promise<{ token: string }> };

function json(body: unknown, init: ResponseInit = {}, rateLimit?: RateLimitOutcome) {
  const response = Response.json(body, { ...init, headers: { ...privateHeaders, ...init.headers } });
  return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
}

function failure(error: unknown, action: string, rateLimit?: RateLimitOutcome) {
  const response = clubChargeApiError(error, action);
  for (const [name, value] of Object.entries(privateHeaders)) response.headers.set(name, value);
  return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
}

async function getHandler(request: Request, context: RouteContext) {
  let rateLimit: RateLimitOutcome | undefined;
  try {
    const { token } = await context.params;
    rateLimit = await checkClubChargePayRateLimit(request, token, "read");
    if (!rateLimit.allowed) return json({ error: "RATE_LIMITED", message: "Too many requests. Try again later." }, { status: 429 }, rateLimit);
    const status = await readPublicClubChargeStatus(token);
    if (!status) return json({ error: "NOT_FOUND", message: "This payment link is not valid." }, { status: 404 }, rateLimit);
    return json({ status }, undefined, rateLimit);
  } catch (error) {
    return failure(error, "Reading a club charge status", rateLimit);
  }
}

async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  let rateLimit: RateLimitOutcome | undefined;
  try {
    const { token } = await context.params;
    rateLimit = await checkClubChargePayRateLimit(request, token, "pay");
    if (!rateLimit.allowed) return json({ error: "RATE_LIMITED", message: "Too many tries. Try again in a few minutes." }, { status: 429 }, rateLimit);
    const raw = await readBodyWithLimit(request, maximumBodyBytes);
    if (raw === null) return json({ error: "BODY_TOO_LARGE", message: "That request was too large." }, { status: 413 }, rateLimit);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return json({ error: "INVALID_CLUB_PAYMENT_REQUEST", message: "That request was not valid." }, { status: 400 }, rateLimit);
    }
    // Strict: an amount, a fee or anything else the browser might add is refused, not ignored.
    const input = payClubChargeSchema.parse(body);
    // Only a Stripe club pays without a card token: for any other club a missing token is the same 400 as before.
    if (!input.sourceId && (await loadClubChargeProvider(token)) !== "STRIPE") squarePayClubChargeSchema.parse(body);
    const result = await startClubCardPayment(token, input);
    return json({ outcome: result.outcome, ...(result.redirectUrl ? { redirectUrl: result.redirectUrl } : {}) }, { status: 202 }, rateLimit);
  } catch (error) {
    return failure(error, "Paying a club charge", rateLimit);
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
