import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import { parseTimelineFilters, TIMELINE_EXPORT_LIMIT } from "@/modules/communications/timeline-domain";
import { personCommunicationsCsv } from "@/modules/communications/timeline-export";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { getPersonDetail } from "@/modules/system-admin/people-directory";
import { resolvePeopleViewer } from "@/modules/system-admin/people-access";
import { loadPersonCommunications } from "@/modules/system-admin/person-communications";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

/**
 * One person's cross-event communication history as a CSV (#179), for a system administrator only. Metadata only, health
 * subjects withheld, and audited as a cross-event identity read before the file is handed over.
 */
async function getHandler(request: Request, context: { params: Promise<{ kind: string; id: string }> }) {
  try {
    const viewer = await resolvePeopleViewer();
    if (!viewer.user) return Response.json({ error: "UNAUTHENTICATED", message: "Sign in again to download this file." }, { status: 401 });
    if (viewer.scope !== "full") return Response.json({ error: "FORBIDDEN", message: "You don't have access to download this file." }, { status: 403 });
    const notFound = () => Response.json({ error: "PERSON_NOT_FOUND", message: "That person was not found." }, { status: 404 });
    const { kind, id } = await context.params;
    if ((kind !== "staff" && kind !== "account") || id.length > 64) return notFound();
    const person = await getPersonDetail(kind, id, viewer.scope);
    if (!person) return notFound();
    const params = new URL(request.url).searchParams;
    const communications = await loadPersonCommunications(
      { userId: viewer.user.id, scope: viewer.scope, globalRole: viewer.user.globalRole === "SYSTEM_ADMIN" ? "SYSTEM_ADMIN" : null },
      { kind, id, staffId: person.staffId, accountId: person.accountId },
      { filters: parseTimelineFilters((name) => params.get(name)), limit: TIMELINE_EXPORT_LIMIT, surface: "PERSON_COMMUNICATIONS_EXPORT" },
    );
    if (!communications) return Response.json({ error: "FORBIDDEN", message: "You don't have access to download this file." }, { status: 403 });
    // The file name holds no name or email: only the record id.
    return csvDownloadResponse(personCommunicationsCsv(communications, CONFERENCE_TIME_ZONE), exportFileName({ scope: id, kind: "communication-history" }));
  } catch (error) {
    logError("Person communication export failed", error);
    return Response.json({ error: "TIMELINE_EXPORT_FAILED", message: "The communication history could not be downloaded." }, { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);
