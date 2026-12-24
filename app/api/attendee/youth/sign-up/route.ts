import { cookies } from "next/headers";
import { after } from "next/server";
import { withRequestContext } from "@/lib/request-context";
import { validateChosenPassword } from "@/modules/access/passwords";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import {
  deliverQueuedAttendeeEmail,
  queueAttendeeVerificationEmail,
} from "@/modules/attendee-accounts/attendee-email-dispatch";
import { mintAttendeeCodeWithoutSending } from "@/modules/attendee-accounts/attendee-email";
import { ATTENDEE_PENDING_REQUEST_LIFETIME_HOURS } from "@/modules/attendee-accounts/codes";
import { ATTENDEE_PENDING_COOKIE_NAME } from "@/modules/attendee-accounts/session-store";
import { deliverClubFormSubmittedEmails } from "@/modules/club-forms/submission-alert";
import { applyRateLimitHeaders, type RateLimitOutcome } from "@/modules/rate-limit/domain";
import { checkAttendeeSignUpRateLimit, checkYouthParentEmailRateLimit } from "@/modules/rate-limit/service";
import { requireTurnstile, TURNSTILE_ACTIONS } from "@/modules/security/turnstile";
import { youthApiError, youthJson } from "@/modules/youth-accounts/api-errors";
import { canonicalEmail } from "@/modules/youth-accounts/domain";
import { youthNotAvailable } from "@/modules/youth-accounts/errors";
import { youthAccountsEnabled } from "@/modules/youth-accounts/gate";
import { assertParentEmailDiffers, beginYouthSignUp, findUsableYouthCode, youthSignUpSchema } from "@/modules/youth-accounts/signup";

/**
 * A youth starts their own account with a club code. Same sign-up rules as any attendee account, and the same answer
 * whether or not the address already has one.
 */

const SAME_ANSWER = {
  ok: true as const,
  message: "Check your email for a six-digit code, then enter it below.",
};

async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;

  let rateLimit: RateLimitOutcome | undefined;
  const limited = (response: Response) => (rateLimit ? applyRateLimitHeaders(response, rateLimit) : response);
  try {
    if (!(await youthAccountsEnabled())) throw youthNotAvailable();
    const input = youthSignUpSchema.parse(await readJsonWithLimit(request, 16 * 1024));

    rateLimit = await checkAttendeeSignUpRateLimit(request, input.email);
    if (!rateLimit.allowed) {
      return limited(youthJson({ error: "RATE_LIMITED", message: "Too many sign-up attempts. Try again later." }, { status: 429 }));
    }
    const securityCheckFailure = await requireTurnstile(request, {
      action: TURNSTILE_ACTIONS.attendeeSignUp,
      fallback: { kind: "email-code", email: input.email },
    });
    if (securityCheckFailure) return limited(securityCheckFailure);

    const passwordError = await validateChosenPassword(input.password, { email: input.email, displayName: input.displayName });
    if (passwordError) return limited(youthJson({ error: "WEAK_PASSWORD", message: passwordError }, { status: 400 }));

    // The address limit is counted only for a request that could send an email.
    assertParentEmailDiffers(input.email, input.parentEmail);
    await findUsableYouthCode(input.code);
    if (!(await checkYouthParentEmailRateLimit(canonicalEmail(input.parentEmail))).allowed) {
      return limited(youthJson({ error: "RATE_LIMITED", message: "Too many sign-up attempts. Try again later." }, { status: 429 }));
    }

    const { signUp, parentMessageId } = await beginYouthSignUp(input);
    const dispatch = await queueAttendeeVerificationEmail({
      accountId: signUp.accountId,
      email: input.email,
      displayName: input.displayName,
      alreadyRegistered: signUp.outcome === "existing",
    });
    if (dispatch.messageId) after(() => deliverQueuedAttendeeEmail(dispatch.messageId!));
    if (parentMessageId) after(() => deliverClubFormSubmittedEmails([parentMessageId]));

    (await cookies()).set(ATTENDEE_PENDING_COOKIE_NAME, signUp.pendingToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      expires: signUp.expiresAt,
      maxAge: ATTENDEE_PENDING_REQUEST_LIFETIME_HOURS * 60 * 60,
      priority: "high",
    });

    // Development only, as on the ordinary sign-up, and never for an address that already has an account.
    const developmentCode = !dispatch.configured && process.env.NODE_ENV !== "production" && signUp.outcome !== "existing"
      ? await mintAttendeeCodeWithoutSending({ accountId: signUp.accountId, purpose: "verification" })
      : null;

    return limited(youthJson({ ...SAME_ANSWER, developmentCode: developmentCode ?? undefined }));
  } catch (error) {
    return limited(youthApiError(error, "Youth sign-up"));
  }
}

export const POST = withRequestContext(postHandler);
