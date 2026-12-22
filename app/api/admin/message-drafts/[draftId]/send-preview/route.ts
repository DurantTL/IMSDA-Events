import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubMessageRateLimitKey, rateLimitClubKey } from "@/modules/club-messages/access";
import { staffClubsSendPreviewSchema } from "@/modules/club-messages/draft-send-schemas";
import { previewStaffDraftSend } from "@/modules/club-messages/staff-draft-send";
import { requireBlockBuilderAccess } from "@/modules/content-blocks/access";
import { draftApiError, readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMessagesRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ draftId: string }> };

/**
 * How many people a staff draft would reach in the chosen clubs, by group, and what the Send Check says (#2248). A count
 * only: no address or name leaves the server. Nothing is written or sent. The clubs come from the body and each is checked
 * against who is signed in; the actor comes from the sign-in.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireBlockBuilderAccess();
    const { draftId } = await context.params;
    const input = staffClubsSendPreviewSchema.parse(await readDraftJson(request));
    const rateLimit = await checkClubMessagesRateLimit(request, clubMessageRateLimitKey({ userId: actor.id }), rateLimitClubKey(input.organizationIds));
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many requests. Try again later." }, { status: 429 }), rateLimit);
    }
    const preview = await previewStaffDraftSend({ kind: "STAFF", userId: actor.id }, input.organizationIds, draftId, input.audience);
    return applyRateLimitHeaders(Response.json({ preview }, { headers: { "Cache-Control": "private, no-store" } }), rateLimit);
  } catch (error) {
    return draftApiError(error, "Checking who will get the email");
  }
}

export const POST = withRequestContext(postHandler);
