import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubQuizRateLimitKey, requireClubQuizAccess } from "@/modules/club-quizzes/access";
import { clubQuizApiError } from "@/modules/club-quizzes/api-errors";
import { scoreClubQuizPractice } from "@/modules/club-quizzes/repository";
import { clubQuizPracticeSchema } from "@/modules/club-quizzes/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubQuizRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/**
 * Scores a practice run (#1702): the answers in, the score and each question's right answer out. The club's director or
 * deputy only, and only while the club has quizzes switched on. Nothing is stored: no score, no answers, no taker, and
 * nothing counts toward any result, so there is no audit entry either.
 */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string; quizId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, quizId } = await context.params;
    const { access, actor } = await requireClubQuizAccess(organizationId);
    const rateLimit = await checkClubQuizRateLimit(request, clubQuizRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many tries. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubQuizPracticeSchema.parse(await readRosterJson(request));
    const result = await scoreClubQuizPractice(organizationId, quizId, input.answers, input.version, access.capabilities);
    const response = applyRateLimitHeaders(Response.json({ result }), rateLimit);
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) {
    return clubQuizApiError(error, "Scoring a quiz practice");
  }
}

export const POST = withRequestContext(postHandler);
