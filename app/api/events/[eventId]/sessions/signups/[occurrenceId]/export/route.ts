import { eventSessionsApiError, requireEventSessionsAccess } from "@/modules/event-sessions/api";
import { rosterCsv } from "@/modules/event-sessions/signup-domain";
import { loadRoster, recordRosterExport } from "@/modules/event-sessions/signups";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { withRequestContext } from "@/lib/request-context";

async function getHandler(_request: Request, context: { params: Promise<{ eventId: string; occurrenceId: string }> }) {
  try {
    const { eventId, occurrenceId } = await context.params;
    const access = await requireEventSessionsAccess(eventId);
    const roster = await loadRoster(eventId, occurrenceId);
    await recordRosterExport(eventId, occurrenceId, roster.entries.length, access.user.id);
    return csvDownloadResponse(rosterCsv(roster), exportFileName({ scope: eventId, kind: "session-sign-ups" }));
  } catch (error) {
    return eventSessionsApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
