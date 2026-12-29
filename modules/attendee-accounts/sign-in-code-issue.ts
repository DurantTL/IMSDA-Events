import "server-only";

import { after } from "next/server";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { mintAttendeeCodeWithoutSending } from "@/modules/attendee-accounts/attendee-email";
import {
  deliverQueuedAttendeeEmail,
  queueAttendeeSignInCodeEmail,
} from "@/modules/attendee-accounts/attendee-email-dispatch";
import { beginAttendeeSignInCode } from "@/modules/attendee-accounts/sign-in-code-service";
import { accountNeedsSignInStep } from "@/modules/attendee-accounts/sign-in-gate";
import { bindAttendeeStepUpMessage } from "@/modules/attendee-accounts/step-up-service";
import { acceptInvitesOnArrival } from "@/modules/club-imports/accept-on-arrival";
import type { RateLimitOutcome } from "@/modules/rate-limit/domain";
import { checkAttendeeSignInCodeSendRateLimit } from "@/modules/rate-limit/service";

export type IssuedSignInCode = {
  /** Whether a message was queued (or, in development with no email configured, a code minted). */
  sent: boolean;
  /** The send budget decided no. The person can try again later from the code page. */
  rateLimited: boolean;
  rateLimit: RateLimitOutcome;
  /** Non-production with no email configured only, as for the edit code. Never set in production. */
  developmentCode?: string;
};

/**
 * Sends the sign-in code for this session: retires earlier unspent codes, queues the email, and delivers
 * it after the response. The code itself is minted at delivery and is never held here.
 */
export async function issueSignInCode(input: {
  request: Request;
  accountId: string;
  sessionId: string;
  email: string;
  displayName: string;
}): Promise<IssuedSignInCode> {
  const rateLimit = await checkAttendeeSignInCodeSendRateLimit(input.request, input.accountId);
  if (!rateLimit.allowed) return { sent: false, rateLimited: true, rateLimit };

  const pending = await beginAttendeeSignInCode(input.accountId, input.sessionId);
  const dispatch = await queueAttendeeSignInCodeEmail({
    accountId: input.accountId,
    stepUpCodeId: pending.id,
    email: input.email,
    displayName: input.displayName,
  });
  if (dispatch.messageId) {
    const messageId = dispatch.messageId;
    after(() => deliverQueuedAttendeeEmail(messageId));
    return { sent: true, rateLimited: false, rateLimit };
  }

  // No account email configured. Production cannot get here (the startup contract requires it); a development
  // deployment gets the code in the response, the way the edit code does.
  if (process.env.NODE_ENV === "production") return { sent: false, rateLimited: false, rateLimit };
  const developmentMessageId = `development:sign-in-code:${pending.id}`;
  await bindAttendeeStepUpMessage(pending.id, developmentMessageId);
  const developmentCode = await mintAttendeeCodeWithoutSending({
    accountId: input.accountId,
    purpose: "sign-in-code",
    messageId: developmentMessageId,
  });
  return { sent: Boolean(developmentCode), rateLimited: false, rateLimit, developmentCode: developmentCode ?? undefined };
}

/**
 * Right after a sign-in route created a session: whether that session now owes the emailed code, and if so
 * sends it. Looks the session up by its token hash, so it covers whichever route issued it. Reveals nothing
 * before the password was right, because routes call it only after a session exists.
 */
export async function startSignInCodeIfRequired(input: {
  request: Request;
  accountId: string;
  sessionToken: string;
  /** False for a staff sign-in: signing in to the staff workspace takes no club role. */
  acceptInvites?: false;
}): Promise<{ required: false } | ({ required: true } & Pick<IssuedSignInCode, "sent" | "developmentCode">)> {
  try {
    const session = await getPrisma().attendeeSession.findUnique({
      where: { tokenHash: hashOpaqueToken(input.sessionToken) },
      select: { id: true },
    });
    if (!session) return { required: false };
    const account = await getPrisma().attendeeAccount.findUnique({
      where: { id: input.accountId },
      select: { email: true, displayName: true, status: true, emailVerifiedAt: true },
    });
    if (!account) return { required: false };
    // An open club invite is accepted here, before the check: otherwise a first sign-in from an invite owes no code yet, the role
    // arrives on the account page, and the person lands on the code page with nothing sent. Only for a verified, active address;
    // the acceptance itself refuses a youth account.
    if (input.acceptInvites !== false && account.status === "ACTIVE" && account.emailVerifiedAt) {
      await acceptInvitesOnArrival({ id: input.accountId, verifiedEmail: account.email });
    }
    if ((await accountNeedsSignInStep(input.accountId, session.id)) !== "EMAIL_CODE") return { required: false };
    try {
      const issued = await issueSignInCode({
        request: input.request,
        accountId: input.accountId,
        sessionId: session.id,
        email: account.email,
        displayName: account.displayName,
      });
      return { required: true, sent: issued.sent, developmentCode: issued.developmentCode };
    } catch (error) {
      // The session already owes the code, so nothing opens because a send failed; the code page offers "Send a new code".
      logError("The sign-in code could not be sent after sign-in", error, { accountId: input.accountId });
      return { required: true, sent: false };
    }
  } catch (error) {
    // The gate lookup failed. Ids only. The session gate still sends this person to the code page, where "Send a new code" works, so
    // nothing opens because this step failed and the sign-in itself need not fail with it.
    logError("The sign-in code step failed after sign-in", error, { accountId: input.accountId });
    return { required: false };
  }
}
