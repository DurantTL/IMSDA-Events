import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubPaymentsRateLimitKey, requireClubPaymentsAccess } from "@/modules/club-payments/access";
import { clubChargeApiError } from "@/modules/club-payments/charge-api-errors";
import { cancelUnpaidPlanParts } from "@/modules/club-payments/plan-repository";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubPaymentsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/** The club's director or deputy cancels a payment plan's unpaid parts (#2289). Only this club's own plan; paid and in-flight parts stay. */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string; planId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, planId } = await context.params;
    const { actor } = await requireClubPaymentsAccess(organizationId, { featureRequired: true });
    const rateLimit = await checkClubPaymentsRateLimit(request, clubPaymentsRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const result = await cancelUnpaidPlanParts(organizationId, planId, actor);
    return applyRateLimitHeaders(Response.json(result), rateLimit);
  } catch (error) {
    return clubChargeApiError(error, "Cancelling a club payment plan");
  }
}

export const POST = withRequestContext(postHandler);
