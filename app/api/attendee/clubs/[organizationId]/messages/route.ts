import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubMessageRateLimitKey, requireClubMessageAccess } from "@/modules/club-messages/access";
import { clubMessageApiError } from "@/modules/club-messages/api-errors";
import { sendClubMessage } from "@/modules/club-messages/repository";
import { clubMessageSendSchema } from "@/modules/club-messages/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMessagesRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string }> };

/**
 * The club's director or deputy sends the club's message for the day (#1691). It is queued on the ordinary outbox, so
 * address suppression and announcement opt-outs apply at delivery. One message per club per day, enforced by the
 * database; a repeat of the same request id returns the first result. Only while the club has the feature switched on;
 * another club, a registrar, a reporter, an Area Coordinator and staff without an act-as get a refusal.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { access, actor } = await requireClubMessageAccess(organizationId);
    const rateLimit = await checkClubMessagesRateLimit(request, clubMessageRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many requests. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubMessageSendSchema.parse(await readRosterJson(request));
    const result = await sendClubMessage(organizationId, input, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json({ result }, { status: result.replayed ? 200 : 201 }), rateLimit);
  } catch (error) {
    return clubMessageApiError(error, "Sending a club message");
  }
}

export const POST = withRequestContext(postHandler);
