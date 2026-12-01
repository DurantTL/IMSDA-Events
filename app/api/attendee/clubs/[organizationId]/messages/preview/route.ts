import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubMessageRateLimitKey, requireClubMessageAccess } from "@/modules/club-messages/access";
import { clubMessageApiError } from "@/modules/club-messages/api-errors";
import { previewClubMessage } from "@/modules/club-messages/repository";
import { clubMessagePreviewSchema } from "@/modules/club-messages/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMessagesRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string }> };

/**
 * The club's director or deputy asks how many people a message would reach (#1691). The answer is a count and the words
 * as they will be sent; no address or name leaves the server. Only while the club has club messages switched on;
 * another club, a registrar, a reporter, an Area Coordinator and staff without an act-as get a refusal. Nothing is
 * written or sent.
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
    const input = clubMessagePreviewSchema.parse(await readRosterJson(request));
    const preview = await previewClubMessage(organizationId, input, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json({ preview }), rateLimit);
  } catch (error) {
    return clubMessageApiError(error, "Previewing a club message");
  }
}

export const POST = withRequestContext(postHandler);
