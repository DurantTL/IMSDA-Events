import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubUnitScoringRateLimitKey, requireClubUnitScoringAccess } from "@/modules/club-unit-scoring/access";
import { clubUnitScoringApiError } from "@/modules/club-unit-scoring/api-errors";
import { saveClubMeetingScores } from "@/modules/club-unit-scoring/repository";
import { clubMeetingScoresSchema } from "@/modules/club-unit-scoring/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubUnitScoringRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; meetingNoteId: string }> };

/** The director or deputy saves every unit's scores for one meeting, replacing what it had (#494). Audited with counts only. */
async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, meetingNoteId } = await context.params;
    const { actor } = await requireClubUnitScoringAccess(organizationId);
    const rateLimit = await checkClubUnitScoringRateLimit(request, clubUnitScoringRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubMeetingScoresSchema.parse(await readRosterJson(request));
    const result = await saveClubMeetingScores(organizationId, meetingNoteId, input, actor);
    return applyRateLimitHeaders(Response.json(result), rateLimit);
  } catch (error) {
    return clubUnitScoringApiError(error, "Saving unit scores");
  }
}

export const PUT = withRequestContext(putHandler);
