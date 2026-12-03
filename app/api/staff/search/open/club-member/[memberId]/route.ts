import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { getCurrentSession } from "@/modules/access/current-session";
import { openClubMemberFromSearch } from "@/modules/staff-search/club-member-open";

/**
 * GET /api/staff/search/open/club-member/[memberId] (#2105): where a "Club members" search result links. It checks the
 * viewer again, writes the audit entry for opening a child's record, and redirects to the page. A signed-out request gets
 * 401; anyone who may not open that member gets the same 404 as a member that does not exist. Never cached.
 */
async function getHandler(request: Request, context: { params: Promise<{ memberId: string }> }) {
  const headers = { "cache-control": "no-store" };
  const { user } = await getCurrentSession();
  if (!user) {
    return Response.json({ error: "AUTHENTICATION_REQUIRED", message: "Sign in to the staff workspace first." }, { status: 401, headers });
  }
  try {
    const { memberId } = await context.params;
    const path = await openClubMemberFromSearch(user, memberId);
    if (!path) return Response.json({ error: "NOT_FOUND", message: "Not found." }, { status: 404, headers });
    return new Response(null, { status: 303, headers: { ...headers, location: new URL(path, request.url).toString() } });
  } catch (error) {
    logError("Opening a club member from search failed", error);
    return Response.json({ error: "OPEN_FAILED", message: "That record could not be opened right now." }, { status: 500, headers });
  }
}

export const GET = withRequestContext(getHandler);
