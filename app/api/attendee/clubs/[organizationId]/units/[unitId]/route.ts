import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubUnitsRateLimitKey, requireClubUnitsAccess } from "@/modules/club-units/access";
import { clubUnitApiError } from "@/modules/club-units/api-errors";
import { deleteClubUnit, updateClubUnit } from "@/modules/club-units/repository";
import { clubUnitUpdateSchema } from "@/modules/club-units/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubUnitsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; unitId: string }> };

/** The director or deputy renames a unit and/or sets or clears its counselor, captain and scribe (#1690). Audited. */
async function patchHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, unitId } = await context.params;
    const { actor } = await requireClubUnitsAccess(organizationId);
    const rateLimit = await checkClubUnitsRateLimit(request, clubUnitsRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubUnitUpdateSchema.parse(await readRosterJson(request));
    await updateClubUnit(organizationId, unitId, input, actor);
    return applyRateLimitHeaders(Response.json({ updated: true }), rateLimit);
  } catch (error) {
    return clubUnitApiError(error, "Changing a club unit");
  }
}

/** The director or deputy deletes a unit. Its members are unassigned, never deleted (#1690). Audited. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, unitId } = await context.params;
    const { actor } = await requireClubUnitsAccess(organizationId);
    const rateLimit = await checkClubUnitsRateLimit(request, clubUnitsRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const { unassigned } = await deleteClubUnit(organizationId, unitId, actor);
    return applyRateLimitHeaders(Response.json({ deleted: true, unassigned }), rateLimit);
  } catch (error) {
    return clubUnitApiError(error, "Deleting a club unit");
  }
}

export const PATCH = withRequestContext(patchHandler);
export const DELETE = withRequestContext(deleteHandler);
