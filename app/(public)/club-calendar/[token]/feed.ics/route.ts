import { withRequestContext } from "@/lib/request-context";
import { buildClubCalendarFeedBody } from "@/modules/club-calendar/feed";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubCalendarFeedRateLimit } from "@/modules/rate-limit/service";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ token: string }> };

const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

/**
 * A club's private calendar feed (#1999). The address is the credential: an unknown, replaced or turned-off address, and a
 * club that no longer has the calendar on, all get the same plain 404. Never indexed, never cached by a shared cache.
 */
async function getHandler(request: Request, context: RouteContext) {
  const { token } = await context.params;
  const rateLimit = await checkClubCalendarFeedRateLimit(request, token);
  if (!rateLimit.allowed) {
    return applyRateLimitHeaders(new Response("Too many requests", { status: 429, headers: { "Cache-Control": "no-store" } }), rateLimit);
  }
  const body = await buildClubCalendarFeedBody(token);
  if (body === null) return applyRateLimitHeaders(notFound(), rateLimit);
  return applyRateLimitHeaders(new Response(body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="club-calendar.ics"',
      "Cache-Control": "private, max-age=900",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    },
  }), rateLimit);
}

export const GET = withRequestContext(getHandler);
