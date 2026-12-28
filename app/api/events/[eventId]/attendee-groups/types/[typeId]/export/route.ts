import { attendeeGroupsApiError, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { typeRosterCsv } from "@/modules/attendee-groups/domain";
import { loadTypeRoster, recordTypeRosterExport } from "@/modules/attendee-groups/repository";
import { loadRosterExtras } from "@/modules/attendee-groups/roster-extras";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { withRequestContext } from "@/lib/request-context";

async function getHandler(_request: Request, context: { params: Promise<{ eventId: string; typeId: string }> }) {
  try {
    const { eventId, typeId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    const roster = await loadTypeRoster(eventId, typeId);
    const rows = roster.groups.reduce((sum, row) => sum + row.members.length, roster.unassigned.length);
    const ids = [...roster.groups.flatMap((row) => row.members), ...roster.unassigned].map((attendee) => attendee.id);
    const extras = await loadRosterExtras(eventId, ids, { room: access.canExportRooms });
    await recordTypeRosterExport(eventId, typeId, rows, access.user.id);
    return csvDownloadResponse(typeRosterCsv(roster, extras), exportFileName({ scope: eventId, kind: "group-lists" }));
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
