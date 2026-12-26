import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubQuizRateLimitKey, requireClubQuizLeaderAccess } from "@/modules/club-quizzes/access";
import { clubQuizApiError } from "@/modules/club-quizzes/api-errors";
import { clubQuizShareSchema } from "@/modules/club-quizzes/schemas";
import { createClubQuizShare } from "@/modules/club-quizzes/share";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubQuizRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/** The club's director or deputy makes a quiz link for one roster member or unit (#1702). The address is returned once. Audited. */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string; quizId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, quizId } = await context.params;
    const { actor } = await requireClubQuizLeaderAccess(organizationId);
    const rateLimit = await checkClubQuizRateLimit(request, clubQuizRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const target = clubQuizShareSchema.parse(await readRosterJson(request));
    const link = await createClubQuizShare(organizationId, quizId, target, actor.accountId);
    return applyRateLimitHeaders(Response.json({ link }, { status: 201, headers: { "Cache-Control": "no-store" } }), rateLimit);
  } catch (error) {
    return clubQuizApiError(error, "Making a quiz link");
  }
}

export const POST = withRequestContext(postHandler);
