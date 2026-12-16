import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubEquipmentRateLimitKey, requireClubEquipmentAccess } from "@/modules/club-equipment/access";
import { clubEquipmentApiError } from "@/modules/club-equipment/api-errors";
import { lendClubEquipment } from "@/modules/club-equipment/repository";
import { clubEquipmentLendSchema } from "@/modules/club-equipment/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubEquipmentRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; itemId: string }> };

/** The director or deputy lends some of an item to a person on the roster, with a due date (#1699). Audited. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, itemId } = await context.params;
    const { actor } = await requireClubEquipmentAccess(organizationId);
    const rateLimit = await checkClubEquipmentRateLimit(request, clubEquipmentRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubEquipmentLendSchema.parse(await readRosterJson(request));
    const loan = await lendClubEquipment(organizationId, itemId, input, actor);
    return applyRateLimitHeaders(Response.json({ loan }, { status: 201 }), rateLimit);
  } catch (error) {
    return clubEquipmentApiError(error, "Lending club equipment");
  }
}

export const POST = withRequestContext(postHandler);
