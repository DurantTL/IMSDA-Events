import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireAreaDraftAccess } from "@/modules/club-messages/area-draft-access";
import { clubMessageRateLimitKey } from "@/modules/club-messages/access";
import { staffDraftSendPreviewSchema } from "@/modules/club-messages/draft-send-schemas";
import { previewStaffDraftSend } from "@/modules/club-messages/staff-draft-send";
import { draftApiError, readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMessagesRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ draftId: string }> };

/**
 * How many people one of the coordinator's drafts would reach in one chosen club of their area, by group, and what the Send
 * Check says (#2248). A count only: no address or name leaves the server. Nothing is written or sent. The club comes from
 * the body and is checked against the coordinator's ministries; the coordinator comes from the sign-in.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { viewer } = await requireAreaDraftAccess();
    const { draftId } = await context.params;
    const input = staffDraftSendPreviewSchema.parse(await readDraftJson(request));
    const rateLimit = await checkClubMessagesRateLimit(request, clubMessageRateLimitKey({ accountId: viewer.accountId }), input.organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many requests. Try again later." }, { status: 429 }), rateLimit);
    }
    const preview = await previewStaffDraftSend({ kind: "AREA_COORDINATOR", viewer }, input.organizationId, draftId, input.audience);
    return applyRateLimitHeaders(Response.json({ preview }, { headers: { "Cache-Control": "private, no-store" } }), rateLimit);
  } catch (error) {
    return draftApiError(error, "Checking who will get the email");
  }
}

export const POST = withRequestContext(postHandler);
