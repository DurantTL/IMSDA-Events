import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubMessageRateLimitKey, requireClubMessageAccess } from "@/modules/club-messages/access";
import { clubDraftApiError } from "@/modules/club-messages/draft-api-errors";
import { sendClubDraft } from "@/modules/club-messages/draft-send";
import { clubDraftSendSchema } from "@/modules/club-messages/draft-send-schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMessagesRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; draftId: string }> };

/**
 * Sends a club's saved draft to its people (#2190, step 5). The body names the audience, the count the person confirmed
 * and an explicit confirm; the server checks the role again, counts again and refuses when the count changed, runs the
 * Send Check on the saved copy and queues the emails on the ordinary outbox. A draft is sent once: a repeat of the same
 * request id returns the first result (200), a different one is refused. The recipient list never comes from the request.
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
    const input = clubDraftSendSchema.parse(await readRosterJson(request));
    const result = await sendClubDraft(organizationId, draftId, input, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json({ result }, { status: result.replayed ? 200 : 201, headers: { "Cache-Control": "private, no-store" } }), rateLimit);
  } catch (error) {
    return clubDraftApiError(error, "Sending the email");
  }
}

export const POST = withRequestContext(postHandler);
