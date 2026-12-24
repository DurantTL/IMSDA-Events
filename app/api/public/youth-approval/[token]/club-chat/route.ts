import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { ClubChatError } from "@/modules/club-chat/errors";
import { allowClubChat, withdrawClubChat } from "@/modules/club-chat/parent-access";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkYouthApprovalRateLimit } from "@/modules/rate-limit/service";
import { youthApiError, youthJson } from "@/modules/youth-accounts/api-errors";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("allow"), version: z.number().int().min(1) }).strict(),
  z.object({ action: z.literal("withdraw") }).strict(),
]);

/** A parent giving or withdrawing permission for club chat on their private link. */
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
    if (input.action === "allow") await allowClubChat(token, input.version);
    else await withdrawClubChat(token);
    return applyRateLimitHeaders(youthJson({ ok: true }), rateLimit);
  } catch (error) {
    if (error instanceof ClubChatError) return youthJson({ error: error.code, message: error.message }, { status: error.status });
    return youthApiError(error, "Deciding club chat permission");
  }
}

export const POST = withRequestContext(postHandler);
