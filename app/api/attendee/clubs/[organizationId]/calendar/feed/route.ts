import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubCalendarRateLimitKey, requireClubCalendarWriteAccess } from "@/modules/club-calendar/access";
import { clubCalendarApiError } from "@/modules/club-calendar/api-errors";
import { createClubCalendarFeedLink, revokeClubCalendarFeedLink } from "@/modules/club-calendar/feed";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubCalendarRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string }> };

const noStore = { "Cache-Control": "no-store" };

/**
 * The club's director or deputy makes the calendar's private feed address, or replaces it (#1999). The address is in the
 * answer once and cannot be read again; replacing it stops the old one. Audited.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { access, actor } = await requireClubCalendarWriteAccess(organizationId);
    const rateLimit = await checkClubCalendarRateLimit(request, clubCalendarRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const result = await createClubCalendarFeedLink(organizationId, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json(result, { headers: noStore }), rateLimit);
  } catch (error) {
    return clubCalendarApiError(error, "Creating the club calendar feed link");
  }
}

/** Turns the feed address off; it stops working at once. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { access, actor } = await requireClubCalendarWriteAccess(organizationId);
    const rateLimit = await checkClubCalendarRateLimit(request, clubCalendarRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const result = await revokeClubCalendarFeedLink(organizationId, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json(result, { headers: noStore }), rateLimit);
  } catch (error) {
    return clubCalendarApiError(error, "Turning off the club calendar feed link");
  }
}

export const POST = withRequestContext(postHandler);
export const DELETE = withRequestContext(deleteHandler);
