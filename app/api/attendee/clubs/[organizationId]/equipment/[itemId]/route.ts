import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubEquipmentRateLimitKey, requireClubEquipmentAccess } from "@/modules/club-equipment/access";
import { clubEquipmentApiError } from "@/modules/club-equipment/api-errors";
import { deleteClubEquipmentItem, updateClubEquipmentItem } from "@/modules/club-equipment/repository";
import { clubEquipmentUpdateSchema } from "@/modules/club-equipment/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubEquipmentRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; itemId: string }> };

/** The director or deputy changes an item: its name, count, condition, place or note (#1699). Audited. */
async function patchHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, itemId } = await context.params;
    const { actor } = await requireClubEquipmentAccess(organizationId);
    const rateLimit = await checkClubEquipmentRateLimit(request, clubEquipmentRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubEquipmentUpdateSchema.parse(await readRosterJson(request));
    await updateClubEquipmentItem(organizationId, itemId, input, actor);
    return applyRateLimitHeaders(Response.json({ updated: true }), rateLimit);
  } catch (error) {
    return clubEquipmentApiError(error, "Changing club equipment");
  }
}

/** The director or deputy deletes an item and its loan history. Refused while any of it is out (#1699). Audited. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, itemId } = await context.params;
    const { actor } = await requireClubEquipmentAccess(organizationId);
    const rateLimit = await checkClubEquipmentRateLimit(request, clubEquipmentRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    await deleteClubEquipmentItem(organizationId, itemId, actor);
    return applyRateLimitHeaders(Response.json({ deleted: true }), rateLimit);
  } catch (error) {
    return clubEquipmentApiError(error, "Deleting club equipment");
  }
}

export const PATCH = withRequestContext(patchHandler);
export const DELETE = withRequestContext(deleteHandler);
