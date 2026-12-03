import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubPaymentsRateLimitKey, requireClubPaymentsAccess } from "@/modules/club-payments/access";
import { clubPaymentApiError } from "@/modules/club-payments/api-errors";
import { changeClubPaymentConnection, ClubPaymentError, getLiveConnection } from "@/modules/club-payments/repository";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubPaymentsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/**
 * The club's director or deputy disconnects the church's account (#2093). Card payments for the club stop at once, the
 * stored access is deleted, and Square is asked to revoke it. Works even if the club has since switched Card payments
 * off, so a director can always take the connection back.
 */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { actor } = await requireClubPaymentsAccess(organizationId, { featureRequired: false });
    const rateLimit = await checkClubPaymentsRateLimit(request, clubPaymentsRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many tries. Try again later." }, { status: 429 }), rateLimit);
    }
    const live = await getLiveConnection(organizationId);
    if (!live) throw new ClubPaymentError("NOT_FOUND", "This club has no card payment connection.");
    const connection = await changeClubPaymentConnection(live.id, "disconnect", actor, { organizationId });
    return applyRateLimitHeaders(Response.json({ connection }), rateLimit);
  } catch (error) {
    return clubPaymentApiError(error, "Disconnecting a club card payment connection");
  }
}

export const POST = withRequestContext(postHandler);
