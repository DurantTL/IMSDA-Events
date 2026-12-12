import { cookies } from "next/headers";
import { z } from "zod";
import { logError } from "@/lib/logger";
import { countPublicMetric } from "@/modules/public-metrics/record";
import { withRequestContext } from "@/lib/request-context";
import { requireTurnstile, TURNSTILE_ACTIONS } from "@/modules/security/turnstile";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { authenticateAttendee } from "@/modules/attendee-accounts/account-service";
import {
  ATTENDEE_SESSION_LIFETIME_SECONDS,
} from "@/modules/attendee-accounts/session-store";
import {
  applyRateLimitHeaders,
  type RateLimitOutcome,
} from "@/modules/rate-limit/domain";
import { checkAttendeeSignInRateLimit } from "@/modules/rate-limit/service";
import { startSignInCodeIfRequired } from "@/modules/attendee-accounts/sign-in-code-issue";
import { attendeeSessionCookie } from "@/modules/security/session-cookies";

/**
 * Password sign-in for a registrant. Separate from `/api/auth/login` by
 * decision, not by accident: that route resolves staff, carries the MFA gate
 * that protects roster export and sensitive data, and sets a different cookie.
 * Nothing an account here holds can satisfy it.
 */

const signInSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
});

const REFUSAL = {
  error: "INVALID_CREDENTIALS",
  message: "The email or password is incorrect, or the account is not ready to sign in yet.",
};

async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;

  let rateLimit: RateLimitOutcome | undefined;
  try {
    const input = signInSchema.parse(await readJsonWithLimit(request, 16 * 1024));
    rateLimit = await checkAttendeeSignInRateLimit(request, input.email);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({
        error: "RATE_LIMITED",
        message: "Too many sign-in attempts. Try again later.",
      }, { status: 429 }), rateLimit);
    }

    const securityCheckFailure = await requireTurnstile(request, {
      action: TURNSTILE_ACTIONS.attendeeSignIn,
      fallback: { kind: "email-code", email: input.email },
    });
    if (securityCheckFailure) return applyRateLimitHeaders(securityCheckFailure, rateLimit);

    const authentication = await authenticateAttendee(
      input.email,
      input.password,
      request.headers.get("user-agent"),
    );
    // An unverified account is refused here in the same words as a wrong
    // password. Saying "verify your email first" would confirm the address is
    // known and that a sign-up for it is outstanding.
    if (!authentication) {
      countPublicMetric(request, "LOGIN_FAILURE", "attendee-password");
      return applyRateLimitHeaders(Response.json(REFUSAL, { status: 401 }), rateLimit);
    }

    attendeeSessionCookie.set((await cookies()), authentication.session.token, { expires: authentication.session.expiresAt, maxAge: ATTENDEE_SESSION_LIFETIME_SECONDS });
    countPublicMetric(request, "LOGIN_SUCCESS", "attendee-password");
    // A club role without two-step sign-in is never let in on a password alone (#1410): the code is sent now and
    // the form moves to step 2. Everyone else gets the same body as before. Only reached once the password was right.
    const signInCode = await startSignInCodeIfRequired({
      request,
      accountId: authentication.accountId,
      sessionToken: authentication.session.token,
    });
    return applyRateLimitHeaders(
      Response.json(signInCode.required
        ? { ok: true, signInCode: { required: true, sent: signInCode.sent, developmentCode: signInCode.developmentCode } }
        : { ok: true }),
      rateLimit,
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      const response = Response.json({
        error: "INVALID_SIGN_IN",
        message: "Enter a valid email address and password.",
      }, { status: 400 });
      return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
    }
    logError("Attendee sign-in failed", error);
    const response = Response.json({
      error: "SIGN_IN_FAILED",
      message: "Sign-in is temporarily unavailable.",
    }, { status: 500 });
    return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
  }
}

export const POST = withRequestContext(postHandler);
