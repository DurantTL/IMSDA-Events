import { withRequestContext } from "@/lib/request-context";
import { requireHonorPermission } from "@/modules/honors/access";
import { instructorApiError } from "@/modules/honors/instructor-api";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { searchInstructorCandidates } from "@/modules/honors/instructor-candidates";
import { checkStaffSearchRateLimit } from "@/modules/rate-limit/service";
import { STAFF_SEARCH_REQUESTS_PER_MINUTE } from "@/modules/staff-search/domain";

/** Staff search club staff to link as an instructor: name, club and role only. CONFIGURE_EVENT on this event. */
async function getHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  try {
    const { eventId } = await context.params;
    const access = await requireHonorPermission(eventId);
    const outcome = await checkStaffSearchRateLimit(access.user.id, STAFF_SEARCH_REQUESTS_PER_MINUTE);
    if (!outcome.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many searches. Wait a moment and try again." }, { status: 429 }), outcome);
    }
    const query = new URL(request.url).searchParams.get("q") ?? "";
    return Response.json(await searchInstructorCandidates(eventId, access.user, query), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return instructorApiError(error, "Searching club staff");
  }
}

export const GET = withRequestContext(getHandler);
