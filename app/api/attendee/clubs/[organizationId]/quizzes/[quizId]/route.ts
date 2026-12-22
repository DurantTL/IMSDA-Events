import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubQuizRateLimitKey, requireClubQuizAccess } from "@/modules/club-quizzes/access";
import { clubQuizApiError } from "@/modules/club-quizzes/api-errors";
import { deleteClubQuiz, replaceClubQuiz } from "@/modules/club-quizzes/repository";
import { clubQuizReplaceSchema } from "@/modules/club-quizzes/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubQuizRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; quizId: string }> };

/** The director or deputy saves a quiz: its title, time limit and questions together (#1702). Audited. */
async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, quizId } = await context.params;
    const { actor } = await requireClubQuizAccess(organizationId);
    const rateLimit = await checkClubQuizRateLimit(request, clubQuizRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubQuizReplaceSchema.parse(await readRosterJson(request));
    const saved = await replaceClubQuiz(organizationId, quizId, input, actor);
    return applyRateLimitHeaders(Response.json({ updated: true, version: saved.version }), rateLimit);
  } catch (error) {
    return clubQuizApiError(error, "Changing a club quiz");
  }
}

/** The director or deputy deletes a quiz and its questions (#1702). Audited. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, quizId } = await context.params;
    const { actor } = await requireClubQuizAccess(organizationId);
    const rateLimit = await checkClubQuizRateLimit(request, clubQuizRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    await deleteClubQuiz(organizationId, quizId, actor);
    return applyRateLimitHeaders(Response.json({ deleted: true }), rateLimit);
  } catch (error) {
    return clubQuizApiError(error, "Deleting a club quiz");
  }
}

export const PUT = withRequestContext(putHandler);
export const DELETE = withRequestContext(deleteHandler);
