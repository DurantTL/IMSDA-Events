import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { getCurrentSession } from "@/modules/access/current-session";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkStaffSearchRateLimit } from "@/modules/rate-limit/service";
import { STAFF_SEARCH_REQUESTS_PER_MINUTE } from "@/modules/staff-search/domain";
import { openAttendeeFromSearch } from "@/modules/staff-search/attendee-open";

/**
 * GET /api/staff/search/open/attendee/[attendeeId] (#2106): where an "Attendees" search result links. It checks the
 * viewer again, writes the audit entry for every open, and redirects to the event's People page with the registration
 * selected. A signed-out request gets 401; anyone who may not open that attendee gets the same 404 as one that does not
 * exist. Rate limited like the search. A request that a browser marks as coming from another site is sent to the event's
 * People page with no audit entry and no registration. Never cached.
 */
const sameSite = (value: string | null) => value === null || value === "same-origin" || value === "none";

async function getHandler(request: Request, context: { params: Promise<{ attendeeId: string }> }) {
  const headers = { "cache-control": "no-store" };
  const { user } = await getCurrentSession();
  if (!user) {
    return Response.json({ error: "AUTHENTICATION_REQUIRED", message: "Sign in to the staff workspace first." }, { status: 401, headers });
  }
  try {
    const outcome = await checkStaffSearchRateLimit(user.id, STAFF_SEARCH_REQUESTS_PER_MINUTE);
    if (!outcome.allowed) {
      return applyRateLimitHeaders(
        Response.json({ error: "RATE_LIMITED", message: "Too many searches. Wait a moment and try again." }, { status: 429, headers }),
        outcome,
      );
    }
    const { attendeeId } = await context.params;
    const path = await openAttendeeFromSearch(user, attendeeId, new Date(), { sameOrigin: sameSite(request.headers.get("sec-fetch-site")) });
    if (!path) return Response.json({ error: "NOT_FOUND", message: "Not found." }, { status: 404, headers });
    return new Response(null, { status: 303, headers: { ...headers, location: path } });
  } catch (error) {
    logError("Opening an attendee from search failed", error);
    return Response.json({ error: "OPEN_FAILED", message: "That record could not be opened right now." }, { status: 500, headers });
  }
}

export const GET = withRequestContext(getHandler);
