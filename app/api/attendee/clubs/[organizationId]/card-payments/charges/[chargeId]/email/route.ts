import { after } from "next/server";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { logError } from "@/lib/logger";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubPaymentsRateLimitKey, requireClubPaymentsAccess } from "@/modules/club-payments/access";
import { clubChargeApiError } from "@/modules/club-payments/charge-api-errors";
import { emailClubChargeLinkSchema } from "@/modules/club-payments/charge-domain";
import { emailClubChargeLink } from "@/modules/club-payments/charge-repository";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubChargeEmailRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/**
 * The club's director or deputy emails the pay link, in the club's name, to one address they type (#2094). Rate limited per
 * director, club, client and recipient. This makes a new link, so a link copied earlier stops working. The email is queued
 * in the same transaction as the new link and delivered after the response; the outbox sweep retries a failed delivery.
 */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string; chargeId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, chargeId } = await context.params;
    const { actor } = await requireClubPaymentsAccess(organizationId, { featureRequired: true });
    const input = emailClubChargeLinkSchema.parse(await readRosterJson(request));
    const rateLimit = await checkClubChargeEmailRateLimit(request, clubPaymentsRateLimitKey(actor), organizationId, input.recipientEmail);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many links sent. Try again later." }, { status: 429 }), rateLimit);
    }
    const { messageId } = await emailClubChargeLink(organizationId, chargeId, input.recipientEmail, actor);
    after(async () => {
      try {
        await processAccountEmailQueue({ messageIds: [messageId], limit: 1 });
      } catch (error) {
        logError("A club charge link was queued but not delivered after the response.", error, { messageId });
      }
    });
    return applyRateLimitHeaders(Response.json({ sent: true }, { status: 201, headers: { "Cache-Control": "private, no-store, max-age=0" } }), rateLimit);
  } catch (error) {
    return clubChargeApiError(error, "Emailing a club charge link");
  }
}

export const POST = withRequestContext(postHandler);
