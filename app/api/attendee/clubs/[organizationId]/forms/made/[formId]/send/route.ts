import { after } from "next/server";
import { withRequestContext } from "@/lib/request-context";
import { logError } from "@/lib/logger";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError, readClubFormJson } from "@/modules/club-forms/api-errors";
import { requireClubMadeFormsViewer } from "@/modules/club-made-forms/access";
import { sendMadeForm } from "@/modules/club-made-forms/repository";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubFormOutingRecipientRateLimit, checkClubFormOutingSendRateLimit } from "@/modules/rate-limit/service";

type RouteContext = { params: Promise<{ organizationId: string; formId: string }> };

/**
 * Sends a club-made form to the chosen members' parents, or sends it again (`resend`) (#2098). Each family gets its
 * own single-use private link in its own email. The send is rate limited once as an action, and each family once per
 * send by its address and the club's daily allowance, the same limits as outing permission slips. Emails are delivered
 * after the response; the outbox sweep retries a failure.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, formId } = await context.params;
    const viewer = await requireClubMadeFormsViewer(organizationId);
    const sendLimit = await checkClubFormOutingSendRateLimit(request, viewer.actor.accountId, organizationId);
    if (!sendLimit.allowed) {
      return applyRateLimitHeaders(
        Response.json({ error: "RATE_LIMITED", message: "You have sent forms too many times this hour or today. Wait a while, then send the rest." }, { status: 429 }),
        sendLimit,
      );
    }
    const { results, messageIds, sent } = await sendMadeForm(viewer, organizationId, formId, await readClubFormJson(request), {
      allowRecipient: (email, familySize) => checkClubFormOutingRecipientRateLimit(organizationId, formId, email, familySize),
    });
    if (messageIds.length > 0) {
      after(async () => {
        try {
          await processAccountEmailQueue({ messageIds, limit: messageIds.length });
        } catch (error) {
          logError("Club-made form links were queued but not delivered after the response.", error, { count: messageIds.length });
        }
      });
    }
    return Response.json({ sent, results }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Sending a club-made form");
  }
}

export const POST = withRequestContext(postHandler);
