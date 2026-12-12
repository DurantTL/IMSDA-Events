import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubPaymentsRateLimitKey, requireClubPaymentsAccess } from "@/modules/club-payments/access";
import { clubChargeApiError } from "@/modules/club-payments/charge-api-errors";
import { cancelClubCharge } from "@/modules/club-payments/charge-repository";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubPaymentsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/** The club's director or deputy cancels an open charge (#2094). Only this club's own charge; a paid or in-flight one is refused. */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string; chargeId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, chargeId } = await context.params;
    const { actor } = await requireClubPaymentsAccess(organizationId, { featureRequired: true });
    const rateLimit = await checkClubPaymentsRateLimit(request, clubPaymentsRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    await cancelClubCharge(organizationId, chargeId, actor);
    return applyRateLimitHeaders(Response.json({ cancelled: true }), rateLimit);
  } catch (error) {
    return clubChargeApiError(error, "Cancelling a club charge");
  }
}

export const POST = withRequestContext(postHandler);
