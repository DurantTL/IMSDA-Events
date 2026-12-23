import { randomUUID } from "node:crypto";
import { AccessDeniedError, effectivePermissions, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { parseTimelineFilters, TIMELINE_EXPORT_LIMIT } from "@/modules/communications/timeline-domain";
import { registrationTimelineCsv } from "@/modules/communications/timeline-export";
import { findEventTimeZone, loadRegistrationTimeline } from "@/modules/communications/timeline-repository";
import { findActiveMembership } from "@/modules/events/repository";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { eventFileScope } from "@/modules/reporting/export-scope";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

/**
 * One registration's communication history as a CSV (#179), with the same event scope and withheld subjects as the timeline
 * it downloads. It needs what other exports of people need: VIEW_REPORTS and VIEW_SENSITIVE_DATA. No message text. The
 * download is audited with the message count and the filters used.
 */
async function getHandler(request: Request, context: { params: Promise<{ eventId: string; registrationId: string }> }) {
  try {
    const { eventId, registrationId } = await context.params;
    const { user, membership } = await requirePermission(await getCurrentSession(), eventId, "VIEW_REPORTS", findActiveMembership);
    const permissions = effectivePermissions(user, membership);
    // Refused before anything is read.
    if (!permissions.includes("VIEW_SENSITIVE_DATA")) {
      throw new AccessDeniedError("Your event role does not include access to attendee names and contact details.", 403, "PERMISSION_DENIED");
    }
    const params = new URL(request.url).searchParams;
    const timeZone = (await findEventTimeZone(eventId)) ?? CONFERENCE_TIME_ZONE;
    const filters = parseTimelineFilters((name) => params.get(name));
    const timeline = await loadRegistrationTimeline({
      eventId,
      registrationId,
      permissions,
      filters,
      timeZone,
      limit: TIMELINE_EXPORT_LIMIT,
    });
    if (!timeline) return Response.json({ error: "REGISTRATION_NOT_FOUND", message: "That registration was not found for this event." }, { status: 404 });
    // Audit before the file is handed over: if the entry cannot be written, nothing is downloaded.
    await writeAuditLog({
      eventId,
      actorUserId: user.id,
      action: "REGISTRATION_COMMUNICATIONS_EXPORTED",
      entityType: "Registration",
      entityId: registrationId,
      correlationId: randomUUID(),
      summary: `Downloaded a registration's communication history (${timeline.rows.length} messages).`,
      metadata: { messageCount: timeline.rows.length, filters },
    });
    return csvDownloadResponse(registrationTimelineCsv(timeline, timeZone), exportFileName({ scope: await eventFileScope(eventId), kind: "registration-communications" }));
  } catch (error) {
    if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
    logError("Registration communication export failed", error);
    return Response.json({ error: "TIMELINE_EXPORT_FAILED", message: "The email history could not be downloaded." }, { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);
