import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubQuizRateLimitKey, requireClubQuizAccess } from "@/modules/club-quizzes/access";
import { clubQuizApiError } from "@/modules/club-quizzes/api-errors";
import { createClubQuiz } from "@/modules/club-quizzes/repository";
import { clubQuizSaveSchema } from "@/modules/club-quizzes/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubQuizRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/** The club's director or deputy writes a new quiz (#1702). Only while the club has quizzes switched on; another club, a registrar, a reporter, an Area Coordinator and staff without an act-as get a refusal. Audited. */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { actor } = await requireClubQuizAccess(organizationId);
    const rateLimit = await checkClubQuizRateLimit(request, clubQuizRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubQuizSaveSchema.parse(await readRosterJson(request));
    const quiz = await createClubQuiz(organizationId, input, actor);
    return applyRateLimitHeaders(Response.json({ quiz }, { status: 201 }), rateLimit);
  } catch (error) {
    return clubQuizApiError(error, "Writing a club quiz");
  }
}

export const POST = withRequestContext(postHandler);
