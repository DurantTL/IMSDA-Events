import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { reviewAdventurerReport } from "@/modules/adventurer-reports/area-review";
import { adventurerReviewInputSchema } from "@/modules/adventurer-reports/schemas";
import { AreaReviewError } from "@/modules/club-reports/area-review-domain";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { requireAreaCoordinatorApprover } from "@/modules/master-guide/access";
import { masterGuideApiError } from "@/modules/master-guide/api-errors";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkMasterGuideWriteRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/**
 * An Area Coordinator marks a submitted Adventurer monthly report OK or returned, with a note. Their own attendee
 * account with an active Adventurer grant and the second sign-in step; staff acting as a coordinator are refused.
 */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireAreaCoordinatorApprover();
    const rateLimit = await checkMasterGuideWriteRateLimit(request, `account:${actor.accountId}`, `area-review:${actor.accountId}`);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = adventurerReviewInputSchema.parse(await readRosterJson(request));
    const result = await reviewAdventurerReport(input, actor);
    return Response.json({ ok: true, changed: result.changed }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof AreaReviewError) {
      const status = error.code === "NOT_FOUND" || error.code === "FEATURE_OFF" ? 404 : error.code === "NOT_SUBMITTED" || error.code === "CONFLICT" ? 409 : 400;
      return Response.json({ error: error.code, message: error.message }, { status });
    }
    return masterGuideApiError(error, "Reviewing the Adventurer report");
  }
}

export const POST = withRequestContext(postHandler);
