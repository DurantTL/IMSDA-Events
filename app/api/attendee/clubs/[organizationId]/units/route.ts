import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubUnitsRateLimitKey, requireClubUnitsAccess } from "@/modules/club-units/access";
import { clubUnitApiError } from "@/modules/club-units/api-errors";
import { createClubUnit } from "@/modules/club-units/repository";
import { clubUnitCreateSchema } from "@/modules/club-units/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubUnitsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/**
 * The club's director or deputy adds a unit for the club year (#1690). Only while the club has units switched on; another
 * club, a registrar, a reporter, an Area Coordinator and staff without an act-as get a refusal. Audited.
 */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { actor } = await requireClubUnitsAccess(organizationId);
    const rateLimit = await checkClubUnitsRateLimit(request, clubUnitsRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubUnitCreateSchema.parse(await readRosterJson(request));
    const unit = await createClubUnit(organizationId, input, actor);
    return applyRateLimitHeaders(Response.json({ unit }, { status: 201 }), rateLimit);
  } catch (error) {
    return clubUnitApiError(error, "Adding a club unit");
  }
}

export const POST = withRequestContext(postHandler);
