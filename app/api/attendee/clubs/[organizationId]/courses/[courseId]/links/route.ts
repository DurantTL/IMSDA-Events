import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubCourseRateLimit } from "@/modules/rate-limit/service";
import { requireClubCourseLeaderAccess } from "@/modules/training-courses/access";
import { courseApiError } from "@/modules/training-courses/api-errors";
import { createCourseLink } from "@/modules/training-courses/repository";
import { courseLinkSchema } from "@/modules/training-courses/schemas";
import { withRequestContext } from "@/lib/request-context";

/** The club's director or deputy gives a course to one adult on the roster by link (#493). The address is returned once. Audited. */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string; courseId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, courseId } = await context.params;
    const { accountId } = await requireClubCourseLeaderAccess(organizationId);
    const rateLimit = await checkClubCourseRateLimit(request, accountId, organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const { rosterMemberId } = courseLinkSchema.parse(await readRosterJson(request));
    const link = await createCourseLink(organizationId, courseId, rosterMemberId, accountId);
    return applyRateLimitHeaders(Response.json({ link }, { status: 201, headers: { "Cache-Control": "no-store" } }), rateLimit);
  } catch (error) {
    return courseApiError(error, "Making a course link");
  }
}

export const POST = withRequestContext(postHandler);
