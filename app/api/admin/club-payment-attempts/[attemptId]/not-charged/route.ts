import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireStaffClubPaymentsAccess } from "@/modules/club-payments/access";
import { clubPaymentApiError } from "@/modules/club-payments/api-errors";
import { confirmAutoChargeNotMade } from "@/modules/club-payments/autopay-review";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubPaymentsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/**
 * Conference staff who review club payments (a system administrator or an active Clubs Administrator) say that an
 * unanswered automatic charge was not made (#2366). Audited.
 */
async function postHandler(request: Request, context: { params: Promise<{ attemptId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { attemptId } = await context.params;
    const staff = await requireStaffClubPaymentsAccess();
    const rateLimit = await checkClubPaymentsRateLimit(request, `user:${staff.userId}`, "conference");
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    await confirmAutoChargeNotMade(attemptId, staff.userId);
    return applyRateLimitHeaders(Response.json({ closed: true }), rateLimit);
  } catch (error) {
    return clubPaymentApiError(error, "Closing an unanswered automatic charge");
  }
}

export const POST = withRequestContext(postHandler);
