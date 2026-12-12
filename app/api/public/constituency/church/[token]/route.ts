import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readBoundedJson } from "@/modules/constituency-session/api-errors";
import { CHURCH_BODY_MAX_BYTES, churchJson, churchLimited, churchPublicFailure } from "@/modules/constituency-session/church-public-api";
import { churchSubmissionSchema } from "@/modules/constituency-session/church-domain";
import { submitForChurch } from "@/modules/constituency-session/church-repository";
import type { RateLimitOutcome } from "@/modules/rate-limit/domain";
import { checkConstituencyChurchLinkRateLimit } from "@/modules/rate-limit/service";

type Context = { params: Promise<{ token: string }> };

/**
 * A church names one delegate or alternate through its private link (#2047, slice 4). No account, only the token: an unusable link
 * gets the same 404 whatever the reason. The name waits for the conference secretary's office; it is not on the delegate list.
 */
async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  let rateLimit: RateLimitOutcome | undefined;
  try {
    const { token } = await context.params;
    rateLimit = await checkConstituencyChurchLinkRateLimit(request, token, "submit");
    if (!rateLimit.allowed) return churchLimited(rateLimit);
    const form = churchSubmissionSchema.parse(await readBoundedJson(request, CHURCH_BODY_MAX_BYTES));
    return churchJson(await submitForChurch(token, form), rateLimit, { status: 201 });
  } catch (error) {
    return churchPublicFailure(error, "Saving the name", rateLimit);
  }
}

export const POST = withRequestContext(postHandler);
