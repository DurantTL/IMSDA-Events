import { ZodError } from "zod";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubCourseLinkRateLimit } from "@/modules/rate-limit/service";
import { PublicCourseError, loadPublicCourseQuiz, openPublicLesson, submitPublicCourseQuiz } from "@/modules/training-courses/public";
import { publicCourseSchema } from "@/modules/training-courses/schemas";

/**
 * The public course link's own API (#493): open a lesson, take the quiz (no answers), or send the answers (score only).
 * The address is the credential; a turned-off link, a club with courses off and an unknown address all get the same 404.
 */
async function postHandler(request: Request, context: { params: Promise<{ token: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const { token } = await context.params;
  const rateLimit = await checkClubCourseLinkRateLimit(request, token);
  const reply = (body: unknown, status = 200) => applyRateLimitHeaders(Response.json(body, { status, headers: { "Cache-Control": "no-store" } }), rateLimit);
  if (!rateLimit.allowed) return reply({ error: "RATE_LIMITED", message: "Too many attempts. Try again in a few minutes." }, 429);
  try {
    const input = publicCourseSchema.parse(await request.json().catch(() => null));
    if (input.action === "lesson") return reply(await openPublicLesson(token, input.position));
    if (input.action === "quiz") return reply(await loadPublicCourseQuiz(token));
    return reply(await submitPublicCourseQuiz(token, input.answers, input.version));
  } catch (error) {
    if (error instanceof PublicCourseError) return reply({ error: error.code, message: error.message }, error.status);
    if (error instanceof ZodError) return reply({ error: "INVALID_REQUEST", message: "That could not be read. Reload the page and try again." }, 400);
    logError("Public course link failed", error);
    return reply({ error: "REQUEST_FAILED", message: "That could not be completed. Try again." }, 500);
  }
}

export const POST = withRequestContext(postHandler);
