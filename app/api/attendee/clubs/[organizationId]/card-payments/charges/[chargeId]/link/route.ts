import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubPaymentsRateLimitKey, requireClubPaymentsAccess } from "@/modules/club-payments/access";
import { clubChargeApiError } from "@/modules/club-payments/charge-api-errors";
import { replaceClubChargeLink } from "@/modules/club-payments/charge-repository";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubPaymentsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

const privateHeaders = { "Cache-Control": "private, no-store, max-age=0" };

/** The club's director or deputy makes a new pay link for an open charge, shown this once; the earlier link stops working (#2094). */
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
    const link = await replaceClubChargeLink(organizationId, chargeId, actor);
    return applyRateLimitHeaders(Response.json({ link }, { headers: privateHeaders }), rateLimit);
  } catch (error) {
    return clubChargeApiError(error, "Making a new club charge link");
  }
}

export const POST = withRequestContext(postHandler);
