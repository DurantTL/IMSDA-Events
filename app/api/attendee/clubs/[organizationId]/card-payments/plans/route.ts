import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubPaymentsRateLimitKey, requireClubPaymentsAccess } from "@/modules/club-payments/access";
import { clubChargeApiError } from "@/modules/club-payments/charge-api-errors";
import { createClubPaymentPlanSchema } from "@/modules/club-payments/plan-domain";
import { createClubPaymentPlan } from "@/modules/club-payments/plan-repository";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubPaymentsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string }> };
const privateHeaders = { "Cache-Control": "private, no-store, max-age=0" };

/** The club's director or deputy makes a payment plan (#2289). No pay link is returned: links are emailed on the due dates. Audited. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { actor } = await requireClubPaymentsAccess(organizationId, { featureRequired: true });
    const rateLimit = await checkClubPaymentsRateLimit(request, clubPaymentsRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = createClubPaymentPlanSchema.parse(await readRosterJson(request));
    const plan = await createClubPaymentPlan(organizationId, input, actor);
    return applyRateLimitHeaders(Response.json({ plan }, { status: 201, headers: privateHeaders }), rateLimit);
  } catch (error) {
    return clubChargeApiError(error, "Making a club payment plan");
  }
}

export const POST = withRequestContext(postHandler);
