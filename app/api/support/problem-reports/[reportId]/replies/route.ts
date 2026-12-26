import { z } from "zod";
import { DEFAULT_JSON_BODY_MAX_BYTES, readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkProblemReportRateLimit } from "@/modules/rate-limit/service";
import { supportReplyInputSchema } from "@/modules/support/problem-report-domain";
import { addSenderFollowUp } from "@/modules/support/problem-reports";
import { loadSupportViewer } from "@/modules/support/support-viewer";

/** The sender adds to their own support request. Signed in only; someone else's request reads as not found. */
type RouteContext = { params: Promise<{ reportId: string }> };

async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const viewer = await loadSupportViewer();
    if (!viewer.userId && !viewer.accountId) {
      return Response.json({ error: "AUTHENTICATION_REQUIRED", message: "Sign in to reply." }, { status: 401 });
    }
    const input = supportReplyInputSchema.parse(await readJsonWithLimit(request, DEFAULT_JSON_BODY_MAX_BYTES).catch(() => ({})));
    const rateLimit = await checkProblemReportRateLimit(request, viewer.email);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(
        Response.json({ error: "RATE_LIMITED", message: "Too many messages from here. Try again in an hour." }, { status: 429 }),
        rateLimit,
      );
    }
    const { reportId } = await context.params;
    const added = await addSenderFollowUp({ reportId, owner: viewer, message: input.message });
    if (!added) return Response.json({ error: "NOT_FOUND", message: "That request was not found." }, { status: 404 });
    return applyRateLimitHeaders(Response.json({ id: reportId }, { status: 201 }), rateLimit);
  } catch (error) {
    if (error instanceof z.ZodError) return Response.json({ error: "INVALID_REPLY", message: error.issues[0]?.message ?? "Check your reply." }, { status: 400 });
    logError("A support follow-up failed", error);
    return Response.json({ error: "SUPPORT_REPLY_FAILED", message: "Your reply could not be sent. Try again." }, { status: 500 });
  }
}

export const POST = withRequestContext(postHandler);
