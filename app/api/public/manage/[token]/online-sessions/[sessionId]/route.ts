import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { openLinkByManageToken } from "@/modules/online-sessions/access";
import { attendeeLinkJson, linkAccessResponse, linkFailureResponse } from "@/modules/online-sessions/attendee-response";
import { attendeeLinkRequestSchema } from "@/modules/online-sessions/domain";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkPublicManageRateLimit } from "@/modules/rate-limit/service";

/** Join or watch a recording through the private registration link (#86). The link is in this response and nowhere else. */
async function postHandler(request: Request, context: { params: Promise<{ token: string; sessionId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { token, sessionId } = await context.params;
    const rateLimit = await checkPublicManageRateLimit(request, token, "join");
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(attendeeLinkJson({ error: "RATE_LIMITED", message: "Too many requests. Try again in a few minutes." }, 429), rateLimit);
    }
    const { kind } = attendeeLinkRequestSchema.parse(await request.json());
    return applyRateLimitHeaders(linkAccessResponse(await openLinkByManageToken(token, sessionId, kind)), rateLimit);
  } catch (error) { return linkFailureResponse(error); }
}

export const POST = withRequestContext(postHandler);
