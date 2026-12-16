import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubMessageRateLimitKey, requireClubMessageAccess } from "@/modules/club-messages/access";
import { clubDraftApiError } from "@/modules/club-messages/draft-api-errors";
import { previewClubDraftSend } from "@/modules/club-messages/draft-send";
import { clubDraftSendPreviewSchema } from "@/modules/club-messages/draft-send-schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMessagesRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; draftId: string }> };

/**
 * How many people a club draft would reach, by group, and what the Send Check says (#2190, step 5). A count only: no
 * address or name leaves the server. Nothing is written or sent. Same access as sending: the club's director or deputy,
 * with the guardians unlock, while Club messages is on.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, draftId } = await context.params;
    const { access, actor } = await requireClubMessageAccess(organizationId);
    const rateLimit = await checkClubMessagesRateLimit(request, clubMessageRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many requests. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubDraftSendPreviewSchema.parse(await readRosterJson(request));
    const preview = await previewClubDraftSend(organizationId, draftId, input.audience, access.capabilities);
    return applyRateLimitHeaders(Response.json({ preview }, { headers: { "Cache-Control": "private, no-store" } }), rateLimit);
  } catch (error) {
    return clubDraftApiError(error, "Checking who will get the email");
  }
}

export const POST = withRequestContext(postHandler);
