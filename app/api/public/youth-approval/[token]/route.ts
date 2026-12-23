import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkYouthApprovalRateLimit } from "@/modules/rate-limit/service";
import { youthApiError, youthJson } from "@/modules/youth-accounts/api-errors";
import { decideAsParent } from "@/modules/youth-accounts/parent";

const schema = z.object({ decision: z.enum(["approve", "decline", "switch-off"]) }).strict();

/** A parent's button press on their private link. Only a POST changes anything; opening the page never does. */
async function postHandler(request: Request, context: { params: Promise<{ token: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { token } = await context.params;
    const rateLimit = await checkYouthApprovalRateLimit(request, token, "decide");
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(youthJson({ error: "RATE_LIMITED", message: "Too many requests. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = schema.parse(await readJsonWithLimit(request, 1024));
    return applyRateLimitHeaders(youthJson(await decideAsParent(token, input.decision)), rateLimit);
  } catch (error) {
    return youthApiError(error, "Deciding a youth account");
  }
}

export const POST = withRequestContext(postHandler);
