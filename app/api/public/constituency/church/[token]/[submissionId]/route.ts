import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readBoundedJson } from "@/modules/constituency-session/api-errors";
import { CHURCH_BODY_MAX_BYTES, churchJson, churchLimited, churchPublicFailure } from "@/modules/constituency-session/church-public-api";
import { churchSubmissionSchema } from "@/modules/constituency-session/church-domain";
import { removeForChurch, updateForChurch } from "@/modules/constituency-session/church-repository";
import type { RateLimitOutcome } from "@/modules/rate-limit/domain";
import { checkConstituencyChurchLinkRateLimit } from "@/modules/rate-limit/service";

type Context = { params: Promise<{ token: string; submissionId: string }> };

/** A church changes an entry it named and the secretary's office has not yet looked at (#2047, slice 4). */
async function patchHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  let rateLimit: RateLimitOutcome | undefined;
  try {
    const { token, submissionId } = await context.params;
    rateLimit = await checkConstituencyChurchLinkRateLimit(request, token, "submit");
    if (!rateLimit.allowed) return churchLimited(rateLimit);
    const form = churchSubmissionSchema.parse(await readBoundedJson(request, CHURCH_BODY_MAX_BYTES));
    return churchJson(await updateForChurch(token, submissionId, form), rateLimit);
  } catch (error) {
    return churchPublicFailure(error, "Saving the name", rateLimit);
  }
}

/** A church takes back an entry the secretary's office has not yet looked at. */
async function deleteHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  let rateLimit: RateLimitOutcome | undefined;
  try {
    const { token, submissionId } = await context.params;
    rateLimit = await checkConstituencyChurchLinkRateLimit(request, token, "submit");
    if (!rateLimit.allowed) return churchLimited(rateLimit);
    await removeForChurch(token, submissionId);
    return churchJson({ removed: true }, rateLimit);
  } catch (error) {
    return churchPublicFailure(error, "Removing the name", rateLimit);
  }
}

export const PATCH = withRequestContext(patchHandler);
export const DELETE = withRequestContext(deleteHandler);
