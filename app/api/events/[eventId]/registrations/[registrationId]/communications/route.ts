import { AccessDeniedError, effectivePermissions, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { findActiveMembership } from "@/modules/events/repository";
import { parseTimelineFilters } from "@/modules/communications/timeline-domain";
import { findEventTimeZone, loadRegistrationTimeline } from "@/modules/communications/timeline-repository";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

/**
 * The communication timeline of one registration (#179), read only. It needs the same permission as the registration
 * detail. The viewer's event permissions are worked out here from the session and decide, on the server, whether a
 * health-related message keeps its subject and text. Never cached.
 */
async function getHandler(request: Request, context: { params: Promise<{ eventId: string; registrationId: string }> }) {
  try {
    const { eventId, registrationId } = await context.params;
    const { user, membership } = await requirePermission(await getCurrentSession(), eventId, "VIEW_SENSITIVE_DATA", findActiveMembership);
    const params = new URL(request.url).searchParams;
    const filters = parseTimelineFilters((name) => params.get(name));
    // The event's time zone is read only when a date filter needs it.
    const timeZone = filters.since || filters.until ? (await findEventTimeZone(eventId)) ?? undefined : undefined;
    const permissions = effectivePermissions(user, membership);
    const timeline = await loadRegistrationTimeline({ eventId, registrationId, permissions, filters, timeZone });
    if (!timeline) return Response.json({ error: "REGISTRATION_NOT_FOUND", message: "That registration was not found for this event." }, { status: 404 });
    // The page offers the download only to someone the export route will serve.
    const canExport = permissions.includes("VIEW_REPORTS") && permissions.includes("VIEW_SENSITIVE_DATA");
    return Response.json({ ...timeline, canExport }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
    logError("Registration timeline request failed", error);
    return Response.json({ error: "TIMELINE_REQUEST_FAILED", message: "The email history could not be loaded." }, { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);
