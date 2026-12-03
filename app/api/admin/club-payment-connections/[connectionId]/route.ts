import { z } from "zod";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubPaymentApiError } from "@/modules/club-payments/api-errors";
import { requireStaffClubPaymentsAccess } from "@/modules/club-payments/access";
import { CLUB_PAYMENT_STAFF_ACTIONS } from "@/modules/club-payments/domain";
import { changeClubPaymentConnection } from "@/modules/club-payments/repository";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubPaymentsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

const bodySchema = z.object({ action: z.enum(CLUB_PAYMENT_STAFF_ACTIONS) }).strict();

/**
 * Conference staff approve, pause, resume or disconnect a club's card payment connection (#2093): a system administrator
 * or an active Clubs Administrator. Every change is audited. The answer holds the connection's status and dates, never a
 * token.
 */
async function postHandler(request: Request, context: { params: Promise<{ connectionId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { connectionId } = await context.params;
    const staff = await requireStaffClubPaymentsAccess();
    const rateLimit = await checkClubPaymentsRateLimit(request, `user:${staff.userId}`, "conference");
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const { action } = bodySchema.parse(await readRosterJson(request));
    const connection = await changeClubPaymentConnection(connectionId, action, { userId: staff.userId });
    return applyRateLimitHeaders(Response.json({ connection }), rateLimit);
  } catch (error) {
    return clubPaymentApiError(error, "Changing a club card payment connection");
  }
}

export const POST = withRequestContext(postHandler);
