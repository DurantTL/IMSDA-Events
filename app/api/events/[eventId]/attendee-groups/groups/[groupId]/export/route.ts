import { attendeeGroupsApiError, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { rosterCsv } from "@/modules/attendee-groups/domain";
import { compareByName } from "@/lib/list-sort";
import { loadRoster, recordRosterExport } from "@/modules/attendee-groups/repository";
import { loadRosterExtras } from "@/modules/attendee-groups/roster-extras";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { withRequestContext } from "@/lib/request-context";

async function getHandler(_request: Request, context: { params: Promise<{ eventId: string; groupId: string }> }) {
  try {
    const { eventId, groupId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    const view = await loadRoster(eventId, groupId, (ids) => loadRosterExtras(eventId, ids, { room: access.canExportRooms }));
    view.members.sort((left, right) => compareByName(left.attendee, right.attendee));
    await recordRosterExport(eventId, groupId, view.members.length, access.user.id);
    return csvDownloadResponse(rosterCsv(view), exportFileName({ scope: eventId, kind: "group-list" }));
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
