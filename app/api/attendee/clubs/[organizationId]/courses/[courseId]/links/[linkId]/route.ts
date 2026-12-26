import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubCourseRateLimit } from "@/modules/rate-limit/service";
import { requireClubCourseLeaderAccess } from "@/modules/training-courses/access";
import { courseApiError } from "@/modules/training-courses/api-errors";
import { deleteCourseLink } from "@/modules/training-courses/repository";
import { withRequestContext } from "@/lib/request-context";

/** Turns a course link off (#493). The club's director or deputy only. Audited. */
async function deleteHandler(request: Request, context: { params: Promise<{ organizationId: string; courseId: string; linkId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, courseId, linkId } = await context.params;
    const { accountId } = await requireClubCourseLeaderAccess(organizationId);
    const rateLimit = await checkClubCourseRateLimit(request, accountId, organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    await deleteCourseLink(organizationId, courseId, linkId, accountId);
    return applyRateLimitHeaders(Response.json({ ok: true }), rateLimit);
  } catch (error) {
    return courseApiError(error, "Turning off a course link");
  }
}

export const DELETE = withRequestContext(deleteHandler);
