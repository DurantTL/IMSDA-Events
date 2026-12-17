import { z } from "zod";
import { logError } from "@/lib/logger";
import { SIGN_IN_SETUP_INCOMPLETE_MESSAGE, isSecretKeyMissingError } from "@/lib/secret-box";
import { countPublicMetric } from "@/modules/public-metrics/record";
import {
  MfaError,
  beginEnrollmentFromChallenge,
  completeMfaChallenge,
  describeMfaChallenge,
} from "@/modules/access/mfa-service";
import { DEFAULT_POST_LOGIN_DESTINATION } from "@/modules/access/login-routing";
import { resolvePostLoginDestination } from "@/modules/access/post-login-destination";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { SESSION_LIFETIME_SECONDS } from "@/modules/access/session-store";
import { cookies } from "next/headers";
import { issueLinkedAttendeeSession } from "@/modules/account-merge/unified-sign-in";
import {
  ATTENDEE_SESSION_LIFETIME_SECONDS,
} from "@/modules/attendee-accounts/session-store";
import {
  applyRateLimitHeaders,
  type RateLimitOutcome,
} from "@/modules/rate-limit/domain";
import { checkLoginClientRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";
import { staffSessionCookie, attendeeSessionCookie } from "@/modules/security/session-cookies";

/**
 * The second half of sign-in.
 *
 * The challenge token is the only credential here: it is proof that a password
 * was accepted moments ago, is single-use, expires in ten minutes, and is
 * stored as a digest. It is not a session and cannot be used as one.
 */

const challengeSchema = z.object({
  challengeToken: z.string().min(32).max(256),
  action: z.enum(["describe", "begin-enrollment", "verify"]),
  // Whitespace anywhere, not only at the ends. Password managers and phone
  // autofill hand over the grouped form a user sees — "123 456" — and neither a
  // six-digit code nor a NNNNN-NNNNN recovery code legitimately contains a
  // space, so removing them cannot make a wrong code right.
  code: z.string().transform((value) => value.replace(/\s+/g, ""))
    .pipe(z.string().min(1).max(32))
    .optional(),
  // Where a deep link bounced from before landing on /login (#108 queue 1).
  // Only meaningful for a "verify" action; validated with `lib/return-to.ts`
  // before it can steer navigation.
  // `.catch(undefined)`: a repeated, oversized, or non-string `next` is
  // dropped instead of failing an otherwise valid sign-in.
  next: z.string().max(2048).optional().catch(undefined),
});

function mfaErrorResponse(error: MfaError) {
  const status = error.code === "MFA_CHALLENGE_INVALID" ? 401 : 400;
  return Response.json({ error: error.code, message: error.message }, { status });
}

/**
 * The session cookie is already set when this runs, so a routing failure (for
 * example the membership lookup) must not turn a successful sign-in into an
 * error — and on the MFA enrolment path the one-time recovery codes must
 * still reach the person. Falls back to the pre-#108 default instead.
 */
async function postLoginDestinationOrDefault(
  user: Parameters<typeof resolvePostLoginDestination>[0],
  returnTo: string | undefined,
): Promise<string> {
  try {
    return await resolvePostLoginDestination(user, { returnTo });
  } catch (error) {
    logError("MFA sign-in destination could not be resolved; using the default", error);
    return DEFAULT_POST_LOGIN_DESTINATION;
  }
}

async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;

  let rateLimit: RateLimitOutcome | undefined;
  // True only while the second-step code itself is being checked: that is the one place a failure counts (#111).
  let verifying = false;
  try {
    // Shares the sign-in bucket: guessing a six-digit code is a sign-in attempt.
    rateLimit = await checkLoginClientRateLimit(request);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json(
        { error: "RATE_LIMITED", message: "Too many sign-in attempts. Try again later." },
        { status: 429 },
      ), rateLimit);
    }

    const input = challengeSchema.parse(await readJsonWithLimit(request, 16 * 1024));

    if (input.action === "describe") {
      const described = await describeMfaChallenge(input.challengeToken);
      return applyRateLimitHeaders(Response.json(described), rateLimit);
    }

    if (input.action === "begin-enrollment") {
      const offer = await beginEnrollmentFromChallenge(input.challengeToken);
      return applyRateLimitHeaders(Response.json(offer), rateLimit);
    }

    if (!input.code) {
      return applyRateLimitHeaders(Response.json(
        { error: "MFA_CODE_INVALID", message: "Enter the six-digit code from your authenticator." },
        { status: 400 },
      ), rateLimit);
    }

    verifying = true;
    const result = await completeMfaChallenge(input.challengeToken, input.code, {
      userAgent: request.headers.get("user-agent"),
    });
    staffSessionCookie.set((await cookies()), result.session.token, { expires: result.session.expiresAt, maxAge: SESSION_LIFETIME_SECONDS });
    // The password step that handed off to this one counted nothing; the sign-in counts as worked only here.
    countPublicMetric(request, "LOGIN_SUCCESS", "staff-mfa");
    // One account per person (#554): a staff person who just
    // passed the staff second factor also gets their linked attendee session, marked as having
    // passed the second step. Does nothing (null) with no usable link.
    const attendeeSession = await issueLinkedAttendeeSession(result.userId, request.headers.get("user-agent"), { secondFactorVerified: true });
    if (attendeeSession) {
      attendeeSessionCookie.set((await cookies()), attendeeSession.session.token, { expires: attendeeSession.session.expiresAt, maxAge: ATTENDEE_SESSION_LIFETIME_SECONDS });
    }
    const redirectTo = await postLoginDestinationOrDefault(
      { id: result.userId, globalRole: result.globalRole },
      input.next,
    );
    return applyRateLimitHeaders(Response.json({
      ok: true,
      usedRecoveryCode: result.usedRecoveryCode,
      recoveryCodes: result.recoveryCodes,
      redirectTo,
    }), rateLimit);
  } catch (error) {
    if (error instanceof MfaError) {
      if (verifying) countPublicMetric(request, "LOGIN_FAILURE", "staff-mfa");
      const response = mfaErrorResponse(error);
      return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
    }
    if (error instanceof z.ZodError) {
      const response = Response.json(
        { error: "INVALID_REQUEST", message: "That sign-in step could not be completed." },
        { status: 400 },
      );
      return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
    }
    if (isSecretKeyMissingError(error)) {
      // A fresh copy with no encryption key. Say so plainly in the log; the screen gets a message that names no setting.
      logError("Staff sign-in cannot continue: SECRET_ENCRYPTION_KEY is not set on this server. See README, Local setup", error);
      const response = Response.json(
        { error: "SIGN_IN_SETUP_INCOMPLETE", message: SIGN_IN_SETUP_INCOMPLETE_MESSAGE },
        { status: 503 },
      );
      return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
    }
    logError("MFA challenge failed", error);
    const response = Response.json(
      { error: "MFA_FAILED", message: "Sign-in is temporarily unavailable." },
      { status: 500 },
    );
    return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
  }
}

export const POST = withRequestContext(postHandler);
