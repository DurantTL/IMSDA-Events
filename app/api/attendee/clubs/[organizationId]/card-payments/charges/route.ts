import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubPaymentsRateLimitKey, requireClubPaymentsAccess } from "@/modules/club-payments/access";
import { clubChargeApiError } from "@/modules/club-payments/charge-api-errors";
import { createClubChargeSchema } from "@/modules/club-payments/charge-domain";
import { createClubCharge, loadClubChargesPage } from "@/modules/club-payments/charge-repository";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubPaymentsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string }> };
const privateHeaders = { "Cache-Control": "private, no-store, max-age=0" };

/**
 * The club's director or deputy lists the club's charges (#2094). Only while the club has Card payments on; a registrar,
 * a reporter, another club and staff without an act-as get a refusal. Never carries a pay link.
 */
async function getHandler(_request: Request, context: RouteContext) {
  try {
    const { organizationId } = await context.params;
    const { access } = await requireClubPaymentsAccess(organizationId, { featureRequired: true });
    const page = await loadClubChargesPage(organizationId, access.capabilities);
    if (!page) return Response.json({ error: "NOT_FOUND", message: "That page could not be found." }, { status: 404, headers: privateHeaders });
    return Response.json({ charges: page.charges, plans: page.plans, canCreate: page.canCreate }, { headers: privateHeaders });
  } catch (error) {
    return clubChargeApiError(error, "Reading club charges");
  }
}

/** The club's director or deputy makes a charge and gets its private pay link, shown this once (#2094). Audited. */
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
    const input = createClubChargeSchema.parse(await readRosterJson(request));
    const charge = await createClubCharge(organizationId, input, actor);
    return applyRateLimitHeaders(Response.json({ charge }, { status: 201, headers: privateHeaders }), rateLimit);
  } catch (error) {
    return clubChargeApiError(error, "Making a club charge");
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
