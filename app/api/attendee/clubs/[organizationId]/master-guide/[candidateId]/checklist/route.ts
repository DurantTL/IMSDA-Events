import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { requireMasterGuideManager } from "@/modules/master-guide/access";
import { masterGuideApiError } from "@/modules/master-guide/api-errors";
import { clearRequirement, recordRequirement } from "@/modules/master-guide/repository";
import { clearRequirementSchema, recordRequirementSchema } from "@/modules/master-guide/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkMasterGuideChecklistRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/**
 * The club's director or deputy records, corrects or clears one line of a candidate's requirement checklist (#1698).
 * Needs the optional feature on; refused once the conference has approved.
 */
type Context = { params: Promise<{ organizationId: string; candidateId: string }> };

async function write(
  request: Request,
  context: Context,
  action: string,
  run: (organizationId: string, candidateId: string, body: unknown, actor: Awaited<ReturnType<typeof requireMasterGuideManager>>["actor"]) => Promise<void>,
) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, candidateId } = await context.params;
    const { actor } = await requireMasterGuideManager(organizationId);
    const rateLimit = await checkMasterGuideChecklistRateLimit(request, "accountId" in actor ? `account:${actor.accountId}` : `user:${actor.userId}`, organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    await run(organizationId, candidateId, await readRosterJson(request), actor);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return masterGuideApiError(error, action);
  }
}

async function putHandler(request: Request, context: Context) {
  return write(request, context, "Saving the Master Guide checklist item", (organizationId, candidateId, body, actor) =>
    recordRequirement(organizationId, candidateId, recordRequirementSchema.parse(body), actor));
}

async function deleteHandler(request: Request, context: Context) {
  return write(request, context, "Clearing the Master Guide checklist item", (organizationId, candidateId, body, actor) =>
    clearRequirement(organizationId, candidateId, clearRequirementSchema.parse(body).itemKey, actor));
}

export const PUT = withRequestContext(putHandler);
export const DELETE = withRequestContext(deleteHandler);
