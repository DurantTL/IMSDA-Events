import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubQuizRateLimitKey, requireClubQuizLeaderAccess } from "@/modules/club-quizzes/access";
import { clubQuizApiError } from "@/modules/club-quizzes/api-errors";
import { deleteClubQuizShare } from "@/modules/club-quizzes/share";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubQuizRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/** Turns a quiz link off, or deletes a result (#1702). The club's director or deputy only. Audited. */
async function deleteHandler(request: Request, context: { params: Promise<{ organizationId: string; quizId: string; shareId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, quizId, shareId } = await context.params;
    const { actor } = await requireClubQuizLeaderAccess(organizationId);
    const rateLimit = await checkClubQuizRateLimit(request, clubQuizRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    await deleteClubQuizShare(organizationId, quizId, shareId, actor.accountId);
    return applyRateLimitHeaders(Response.json({ ok: true }), rateLimit);
  } catch (error) {
    return clubQuizApiError(error, "Removing a quiz link or result");
  }
}

export const DELETE = withRequestContext(deleteHandler);
