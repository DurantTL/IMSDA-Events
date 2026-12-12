import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { cookies } from "next/headers";
import { countPublicMetric } from "@/modules/public-metrics/record";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { DEFAULT_JSON_BODY_MAX_BYTES, readJsonWithLimit } from "@/modules/access/request-body-limits";
import { passkeyApiError } from "@/modules/attendee-accounts/passkey-api";
import { passkeyVerificationSchema } from "@/modules/attendee-accounts/passkey-schemas";
import { PASSKEY_SIGN_IN_COOKIE } from "@/modules/attendee-accounts/passkey-sign-in";
import { finishPasskeySignIn, PasskeyError } from "@/modules/attendee-accounts/passkeys";
import { ATTENDEE_SESSION_LIFETIME_SECONDS } from "@/modules/attendee-accounts/session-store";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkAttendeePasskeySignInRateLimit } from "@/modules/rate-limit/service";
import { attendeeSessionCookie } from "@/modules/security/session-cookies";

/**
 * Signs in with a passkey (#374). The session starts with the second step
 * already passed, so a director's club opens without a separate code.
 */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const rateLimit = await checkAttendeePasskeySignInRateLimit(request, "verify");
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many sign-in attempts. Try again later." }, { status: 429 }), rateLimit);
    }
    const cookieStore = await cookies();
    const challengeId = cookieStore.get(PASSKEY_SIGN_IN_COOKIE)?.value ?? null;
    // The prompt is single-use whatever happens next.
    cookieStore.delete({ name: PASSKEY_SIGN_IN_COOKIE, path: "/api/attendee/passkeys/sign-in" });
    const { response } = passkeyVerificationSchema.parse(await readJsonWithLimit(request, DEFAULT_JSON_BODY_MAX_BYTES));
    const result = await finishPasskeySignIn(
      challengeId,
      request.headers.get("origin"),
      response as unknown as AuthenticationResponseJSON,
      request.headers.get("user-agent"),
    ).catch((error: unknown) => {
      // Only a real verification failure counts: not a bad body, a store error, or anything after the session starts.
      if (error instanceof PasskeyError && error.code === "PASSKEY_NOT_VERIFIED") countPublicMetric(request, "LOGIN_FAILURE", "attendee-passkey");
      throw error;
    });
    attendeeSessionCookie.set(cookieStore, result.session.token, { expires: result.session.expiresAt, maxAge: ATTENDEE_SESSION_LIFETIME_SECONDS });
    countPublicMetric(request, "LOGIN_SUCCESS", "attendee-passkey");
    return applyRateLimitHeaders(Response.json({ ok: true }), rateLimit);
  } catch (error) {
    return passkeyApiError(error, "Signing in with a passkey");
  }
}

export const POST = withRequestContext(postHandler);
