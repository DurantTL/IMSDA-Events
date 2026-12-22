import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { editParentSignup } from "@/modules/parent-signups/public";
import { parentFailure, parentJson, parentLimited, readParentBody } from "@/modules/parent-signups/public-http";
import type { RateLimitOutcome } from "@/modules/rate-limit/domain";
import { checkParentSignupRateLimit } from "@/modules/rate-limit/service";

/** A parent's change to their own sign-up (#485), from the private link in their email. */
async function patchHandler(request: Request, context: { params: Promise<{ token: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  let rateLimit: RateLimitOutcome | undefined;
  try {
    const { token } = await context.params;
    rateLimit = await checkParentSignupRateLimit(request, token, "submit");
    if (!rateLimit.allowed) return parentLimited(rateLimit);
    const read = await readParentBody(request, rateLimit);
    if ("refusal" in read) return read.refusal;
    return parentJson(await editParentSignup(token, read.body), undefined, rateLimit);
  } catch (error) {
    return parentFailure(error, "Changing a parent sign-up", rateLimit);
  }
}

export const PATCH = withRequestContext(patchHandler);
