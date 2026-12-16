import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubEquipmentRateLimitKey, requireClubEquipmentAccess } from "@/modules/club-equipment/access";
import { clubEquipmentApiError } from "@/modules/club-equipment/api-errors";
import { returnClubEquipment } from "@/modules/club-equipment/repository";
import { clubEquipmentReturnSchema } from "@/modules/club-equipment/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubEquipmentRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; loanId: string }> };

/** The director or deputy takes a loan back, with the condition it came back in (#1699). Audited. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, loanId } = await context.params;
    const { actor } = await requireClubEquipmentAccess(organizationId);
    const rateLimit = await checkClubEquipmentRateLimit(request, clubEquipmentRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubEquipmentReturnSchema.parse(await readRosterJson(request));
    await returnClubEquipment(organizationId, loanId, input, actor);
    return applyRateLimitHeaders(Response.json({ returned: true }), rateLimit);
  } catch (error) {
    return clubEquipmentApiError(error, "Taking back club equipment");
  }
}

export const POST = withRequestContext(postHandler);
