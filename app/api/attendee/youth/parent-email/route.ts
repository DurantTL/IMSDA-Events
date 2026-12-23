import { after } from "next/server";
import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { deliverClubFormSubmittedEmails } from "@/modules/club-forms/submission-alert";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkYouthParentEmailRateLimit, checkYouthResendRateLimit } from "@/modules/rate-limit/service";
import { youthApiError, youthJson } from "@/modules/youth-accounts/api-errors";
import { canonicalEmail } from "@/modules/youth-accounts/domain";
import { getYouthHold } from "@/modules/youth-accounts/hold";
import { resendParentEmail } from "@/modules/youth-accounts/parent";

const schema = z.object({ parentEmail: z.union([z.string().trim().email().max(254), z.literal("")]).optional() }).strict();

/** The waiting youth asks their parent again, optionally at a corrected address. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const hold = await getYouthHold();
    if (!hold) return youthJson({ error: "SIGN_IN_REQUIRED", message: "Sign in first." }, { status: 401 });
    const rateLimit = await checkYouthResendRateLimit(request, hold.accountId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(youthJson({ error: "RATE_LIMITED", message: "You've asked a few times already. Try again in an hour." }, { status: 429 }), rateLimit);
    }
    const input = schema.parse(await readJsonWithLimit(request, 4 * 1024));
    const recipient = input.parentEmail || hold.parentEmail;
    if (recipient && !(await checkYouthParentEmailRateLimit(canonicalEmail(recipient))).allowed) {
      return youthJson({ error: "RATE_LIMITED", message: "That address has had several emails today. Try again tomorrow." }, { status: 429 });
    }
    const messageId = await resendParentEmail(hold.youthAccountId, input.parentEmail || undefined);
    if (messageId) after(() => deliverClubFormSubmittedEmails([messageId]));
    return applyRateLimitHeaders(youthJson({ ok: true }), rateLimit);
  } catch (error) {
    return youthApiError(error, "Asking a parent again");
  }
}

export const POST = withRequestContext(postHandler);
