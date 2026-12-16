import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubEquipmentRateLimitKey, requireClubEquipmentAccess } from "@/modules/club-equipment/access";
import { clubEquipmentApiError } from "@/modules/club-equipment/api-errors";
import { createClubEquipmentItem } from "@/modules/club-equipment/repository";
import { clubEquipmentCreateSchema } from "@/modules/club-equipment/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubEquipmentRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/** The club's director or deputy adds an item to the equipment list (#1699). Only while the club has equipment switched on; another club, a registrar, a reporter, an Area Coordinator and staff without an act-as get a refusal. Audited. */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { actor } = await requireClubEquipmentAccess(organizationId);
    const rateLimit = await checkClubEquipmentRateLimit(request, clubEquipmentRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubEquipmentCreateSchema.parse(await readRosterJson(request));
    const item = await createClubEquipmentItem(organizationId, input, actor);
    return applyRateLimitHeaders(Response.json({ item }, { status: 201 }), rateLimit);
  } catch (error) {
    return clubEquipmentApiError(error, "Adding club equipment");
  }
}

export const POST = withRequestContext(postHandler);
