import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubUnitScoringRateLimitKey, requireClubUnitScoringAccess } from "@/modules/club-unit-scoring/access";
import { clubUnitScoringApiError } from "@/modules/club-unit-scoring/api-errors";
import { createClubScoringItem } from "@/modules/club-unit-scoring/repository";
import { clubScoringItemCreateSchema } from "@/modules/club-unit-scoring/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubUnitScoringRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/** The club's director or deputy adds a unit scoring item (#494). Only while the club has unit scoring switched on; another club, a registrar, a reporter, an Area Coordinator and staff without an act-as get a refusal. Audited. */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { actor } = await requireClubUnitScoringAccess(organizationId);
    const rateLimit = await checkClubUnitScoringRateLimit(request, clubUnitScoringRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubScoringItemCreateSchema.parse(await readRosterJson(request));
    const item = await createClubScoringItem(organizationId, input, actor);
    return applyRateLimitHeaders(Response.json({ item }, { status: 201 }), rateLimit);
  } catch (error) {
    return clubUnitScoringApiError(error, "Adding a unit scoring item");
  }
}

export const POST = withRequestContext(postHandler);
