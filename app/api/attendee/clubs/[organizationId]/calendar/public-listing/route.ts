import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubCalendarRateLimitKey, requireClubCalendarWriteAccess } from "@/modules/club-calendar/access";
import { clubCalendarApiError } from "@/modules/club-calendar/api-errors";
import { setClubCalendarPublicListing } from "@/modules/club-calendar/public-listing";
import { clubCalendarPublicListingSchema } from "@/modules/club-calendar/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubCalendarRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string }> };

/** The club's director or deputy shows the club's meetings on the public club finder, or stops (#1999). Off until then. Audited. */
async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { access, actor } = await requireClubCalendarWriteAccess(organizationId);
    const rateLimit = await checkClubCalendarRateLimit(request, clubCalendarRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubCalendarPublicListingSchema.parse(await readRosterJson(request));
    const listing = await setClubCalendarPublicListing(organizationId, input.enabled, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json({ listing }), rateLimit);
  } catch (error) {
    return clubCalendarApiError(error, "Changing the club finder meetings setting");
  }
}

export const PUT = withRequestContext(putHandler);
