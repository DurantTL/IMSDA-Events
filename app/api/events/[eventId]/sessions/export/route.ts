import { eventSessionsApiError, requireEventSessionsAccess } from "@/modules/event-sessions/api";
import { scheduleCsv } from "@/modules/event-sessions/domain";
import { loadSchedule, recordScheduleExport } from "@/modules/event-sessions/repository";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { withRequestContext } from "@/lib/request-context";

async function getHandler(_request: Request, context: { params: Promise<{ eventId: string }> }) {
  try {
    const { eventId } = await context.params;
    const access = await requireEventSessionsAccess(eventId);
    const state = await loadSchedule(eventId);
    await recordScheduleExport(eventId, state.occurrences.length, access.user.id);
    return csvDownloadResponse(scheduleCsv(state), exportFileName({ scope: eventId, kind: "session-schedule" }));
  } catch (error) {
    return eventSessionsApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
