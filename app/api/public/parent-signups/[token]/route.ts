import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { parentSubmissionSchema } from "@/modules/parent-signups/domain";
import { submitParentSignup } from "@/modules/parent-signups/public";
import { parentFailure, parentJson, parentLimited, readParentBody } from "@/modules/parent-signups/public-http";
import { applyRateLimitHeaders, type RateLimitOutcome } from "@/modules/rate-limit/domain";
import { checkParentSignupRateLimit } from "@/modules/rate-limit/service";
import { requireTurnstile, TURNSTILE_ACTIONS } from "@/modules/security/turnstile";

/** A parent's sign-up (#485): no account, the link's token and the registration key. */
async function postHandler(request: Request, context: { params: Promise<{ token: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  let rateLimit: RateLimitOutcome | undefined;
  try {
    const { token } = await context.params;
    rateLimit = await checkParentSignupRateLimit(request, token, "submit");
    if (!rateLimit.allowed) return parentLimited(rateLimit);
    const read = await readParentBody(request, rateLimit);
    if ("refusal" in read) return read.refusal;
    const input = parentSubmissionSchema.parse(read.body);
    const securityCheckFailure = await requireTurnstile(request, { action: TURNSTILE_ACTIONS.parentSignup, fallback: { kind: "public-form" } });
    if (securityCheckFailure) return applyRateLimitHeaders(securityCheckFailure, rateLimit);
    await submitParentSignup(token, input);
    return parentJson({ ok: true }, { status: 201 }, rateLimit);
  } catch (error) {
    return parentFailure(error, "Sending a parent sign-up", rateLimit);
  }
}

export const POST = withRequestContext(postHandler);
