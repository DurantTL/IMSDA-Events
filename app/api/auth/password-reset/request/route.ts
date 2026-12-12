import { after } from "next/server";
import { z } from "zod";
import { issuePasswordReset } from "@/modules/access/auth-service";
import { sendAccountRecoveryEmail } from "@/modules/communications/account-email-dispatch";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { logError } from "@/lib/logger";
import {
  applyRateLimitHeaders,
  mergeRateLimitOutcomes,
  type RateLimitOutcome,
} from "@/modules/rate-limit/domain";
import {
  checkPasswordResetAccountRateLimit,
  checkPasswordResetClientRateLimit,
} from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";
import { requireTurnstile, TURNSTILE_ACTIONS } from "@/modules/security/turnstile";

const requestSchema = z.object({ email: z.string().trim().email().max(254) });

async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;

  let rateLimit: RateLimitOutcome | undefined;
  try {
    rateLimit = await checkPasswordResetClientRateLimit(request);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({
        ok: true,
        message: "If that account exists, password reset instructions are ready.",
      }), rateLimit);
    }

    const { email } = requestSchema.parse(await readJsonWithLimit(request, 16 * 1024));
    rateLimit = mergeRateLimitOutcomes(
      rateLimit,
      await checkPasswordResetAccountRateLimit(request, email)
    );
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({
        ok: true,
        message: "If that account exists, password reset instructions are ready.",
      }), rateLimit);
    }

    const securityCheckFailure = await requireTurnstile(request, {
      action: TURNSTILE_ACTIONS.forgotPassword,
      fallback: { kind: "email-code", email: email },
    });
    if (securityCheckFailure) return applyRateLimitHeaders(securityCheckFailure, rateLimit);

    // With email configured the link is emailed and never returned — the
    // response is identical whether or not the account exists. Without it, the
    // development fallback still shows the link, because otherwise there is no
    // way to obtain one at all. Production cannot reach that branch: the
    // startup contract requires the sender address and the Resend key.
    //
    // In production the response never waits on email delivery, so the reply
    // does not depend on email delivery; a failure is logged. Elsewhere the call is
    // awaited so the development fallback below can tell whether email is set up.
    const sending = sendAccountRecoveryEmail(email);
    let token: string | null = null;
    if (process.env.NODE_ENV === "production") {
      const settled = sending.then(
        () => undefined,
        (error: unknown) => logError("Password reset email could not be sent", error),
      );
      after(() => settled);
    } else {
      const emailed = await sending;
      token = emailed.configured ? null : await issuePasswordReset(email);
    }
    const resetUrl = token && process.env.NODE_ENV !== "production"
      ? `${new URL(request.url).origin}/reset-password?token=${encodeURIComponent(token)}`
      : undefined;
    return applyRateLimitHeaders(Response.json({
      ok: true,
      message: "If that account exists, password reset instructions are ready.",
      resetUrl,
    }), rateLimit);
  } catch (error) {
    if (error instanceof z.ZodError) {
      const response = Response.json({ error: "INVALID_EMAIL", message: "Enter a valid email address." }, { status: 400 });
      return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
    }
    logError("Password reset request failed", error);
    const response = Response.json({ error: "RESET_REQUEST_FAILED", message: "Password reset is temporarily unavailable." }, { status: 500 });
    return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
  }
}

export const POST = withRequestContext(postHandler);
