import { ZodError } from "zod";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { publicQuizSchema } from "@/modules/club-quizzes/schemas";
import { PublicQuizError, startPublicQuiz, submitPublicQuiz } from "@/modules/club-quizzes/share";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubQuizLinkRateLimit } from "@/modules/rate-limit/service";

/**
 * The public quiz link's own API (#1702): start the attempt (questions, no answers) or send the answers (score only).
 * The address is the credential; a turned-off link, a club with quizzes off and an unknown address all get the same 404.
 */
async function postHandler(request: Request, context: { params: Promise<{ token: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const { token } = await context.params;
  const rateLimit = await checkClubQuizLinkRateLimit(request, token);
  const reply = (body: unknown, status = 200) => applyRateLimitHeaders(Response.json(body, { status, headers: { "Cache-Control": "no-store" } }), rateLimit);
  if (!rateLimit.allowed) return reply({ error: "RATE_LIMITED", message: "Too many attempts. Try again in a few minutes." }, 429);
  try {
    const input = publicQuizSchema.parse(await request.json().catch(() => null));
    return reply(input.action === "start" ? await startPublicQuiz(token) : await submitPublicQuiz(token, input.answers));
  } catch (error) {
    if (error instanceof PublicQuizError) return reply({ error: error.code, message: error.message }, error.status);
    if (error instanceof ZodError) return reply({ error: "INVALID_REQUEST", message: "That could not be read. Reload the page and try again." }, 400);
    logError("Public quiz link failed", error);
    return reply({ error: "REQUEST_FAILED", message: "That could not be completed. Try again." }, 500);
  }
}

export const POST = withRequestContext(postHandler);
