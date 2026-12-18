import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireAreaDraftAccess } from "@/modules/club-messages/area-draft-access";
import { clubMessageRateLimitKey } from "@/modules/club-messages/access";
import { staffDraftSendSchema } from "@/modules/club-messages/draft-send-schemas";
import { sendStaffDraft } from "@/modules/club-messages/staff-draft-send";
import { draftApiError, readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMessagesRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ draftId: string }> };

/**
 * Sends one of the coordinator's drafts to ONE chosen club's roster, a club of their own area (#2248). The body names the
 * club, the audience, the count the person confirmed and an explicit confirm; the server checks the coordinator and the
 * club, counts again and refuses when the count changed, runs the Send Check on the saved copy and queues the emails on the
 * ordinary outbox. A draft is sent once: a repeat of the same request id returns the first result (200), a different one is
 * refused. The recipient list never comes from the request.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { viewer } = await requireAreaDraftAccess();
    const { draftId } = await context.params;
    const { organizationId, ...input } = staffDraftSendSchema.parse(await readDraftJson(request));
    const rateLimit = await checkClubMessagesRateLimit(request, clubMessageRateLimitKey({ accountId: viewer.accountId }), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many requests. Try again later." }, { status: 429 }), rateLimit);
    }
    const result = await sendStaffDraft({ kind: "AREA_COORDINATOR", viewer }, organizationId, draftId, input);
    return applyRateLimitHeaders(Response.json({ result }, { status: result.replayed ? 200 : 201, headers: { "Cache-Control": "private, no-store" } }), rateLimit);
  } catch (error) {
    return draftApiError(error, "Sending the email");
  }
}

export const POST = withRequestContext(postHandler);
