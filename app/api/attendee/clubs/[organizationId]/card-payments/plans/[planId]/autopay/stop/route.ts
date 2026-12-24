import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubPaymentsRateLimitKey, requireClubPaymentsAccess } from "@/modules/club-payments/access";
import { stopPlanAutopayAsDirector } from "@/modules/club-payments/autopay-repository";
import { clubChargeApiError } from "@/modules/club-payments/charge-api-errors";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubPaymentsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/**
 * The club's director or deputy stops a plan's automatic charges (#2366). Only this club's own plan. Like disconnecting,
 * it does not need the feature on: charging can always be stopped. Audited.
 */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string; planId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, planId } = await context.params;
    const { actor } = await requireClubPaymentsAccess(organizationId, { featureRequired: false });
    const rateLimit = await checkClubPaymentsRateLimit(request, clubPaymentsRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    await stopPlanAutopayAsDirector(organizationId, planId, actor);
    return applyRateLimitHeaders(Response.json({ stopped: true }), rateLimit);
  } catch (error) {
    return clubChargeApiError(error, "Stopping automatic charges");
  }
}

export const POST = withRequestContext(postHandler);
