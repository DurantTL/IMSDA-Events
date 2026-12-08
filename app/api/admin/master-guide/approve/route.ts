import { AccessDeniedError } from "@/modules/access/authorization";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { requireConferenceApprover } from "@/modules/master-guide/access";
import { masterGuideApiError } from "@/modules/master-guide/api-errors";
import { approveForConference } from "@/modules/master-guide/repository";
import { conferenceApprovalSchema } from "@/modules/master-guide/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkMasterGuideWriteRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/**
 * The conference approves a Master Guide candidate the Area Coordinator approved (#1698): the last step of the chain, and the
 * one write staff have here. A system administrator or an active Clubs Administrator on their own sign-in; anyone else is
 * refused. The candidate must be waiting for this step in a conference club that uses the feature.
 */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireConferenceApprover();
    const rateLimit = await checkMasterGuideWriteRateLimit(request, `user:${actor.userId}`, "conference");
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many approvals. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = conferenceApprovalSchema.parse(await readRosterJson(request));
    await approveForConference(input.candidateId, actor);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      return Response.json({ error: error.code, message: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
    }
    return masterGuideApiError(error, "Approving the Master Guide candidate");
  }
}

export const POST = withRequestContext(postHandler);
