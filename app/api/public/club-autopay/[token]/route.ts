import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { loadAutopayStopView, stopAutopayByToken } from "@/modules/club-payments/autopay-repository";
import { clubChargeApiError } from "@/modules/club-payments/charge-api-errors";
import { applyRateLimitHeaders, type RateLimitOutcome } from "@/modules/rate-limit/domain";
import { checkClubChargePayRateLimit } from "@/modules/rate-limit/service";

/**
 * The emailed stop link's button (#2366): no account, only the signed token. Only POST changes anything, so a mail
 * scanner that opens the link stops nothing. Pressing it again is fine.
 */
const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

async function postHandler(request: Request, context: { params: Promise<{ token: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  let rateLimit: RateLimitOutcome | undefined;
  const json = (body: unknown, status = 200) => {
    const response = Response.json(body, { status, headers: privateHeaders });
    return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
  };
  try {
    const { token } = await context.params;
    rateLimit = await checkClubChargePayRateLimit(request, token, "pay");
    if (!rateLimit.allowed) return json({ error: "RATE_LIMITED", message: "Too many tries. Try again in a few minutes." }, 429);
    if (!(await stopAutopayByToken(token))) return json({ error: "NOT_FOUND", message: "This link is not valid." }, 404);
    return json({ stopped: true, inFlight: (await loadAutopayStopView(token))?.inFlight ?? false });
  } catch (error) {
    return clubChargeApiError(error, "Stopping automatic charges");
  }
}

export const POST = withRequestContext(postHandler);
