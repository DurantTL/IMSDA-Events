import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubUnitScoringRateLimitKey, requireClubUnitScoringAccess } from "@/modules/club-unit-scoring/access";
import { clubUnitScoringApiError } from "@/modules/club-unit-scoring/api-errors";
import { deleteClubScoringItem, updateClubScoringItem } from "@/modules/club-unit-scoring/repository";
import { clubScoringItemUpdateSchema } from "@/modules/club-unit-scoring/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubUnitScoringRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; itemId: string }> };

/** The director or deputy changes a scoring item's name or points (#494). Audited. */
async function patchHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, itemId } = await context.params;
    const { actor } = await requireClubUnitScoringAccess(organizationId);
    const rateLimit = await checkClubUnitScoringRateLimit(request, clubUnitScoringRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubScoringItemUpdateSchema.parse(await readRosterJson(request));
    await updateClubScoringItem(organizationId, itemId, input, actor);
    return applyRateLimitHeaders(Response.json({ updated: true }), rateLimit);
  } catch (error) {
    return clubUnitScoringApiError(error, "Changing a unit scoring item");
  }
}

/** The director or deputy deletes a scoring item and the scores given for it (#494). Audited. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, itemId } = await context.params;
    const { actor } = await requireClubUnitScoringAccess(organizationId);
    const rateLimit = await checkClubUnitScoringRateLimit(request, clubUnitScoringRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    await deleteClubScoringItem(organizationId, itemId, actor);
    return applyRateLimitHeaders(Response.json({ deleted: true }), rateLimit);
  } catch (error) {
    return clubUnitScoringApiError(error, "Deleting a unit scoring item");
  }
}

export const PATCH = withRequestContext(patchHandler);
export const DELETE = withRequestContext(deleteHandler);
