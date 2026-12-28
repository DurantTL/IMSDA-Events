import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { previewFill } from "@/modules/attendee-groups/bulk";
import { withRequestContext } from "@/lib/request-context";

/** A proposal only: nothing is written. */
async function getHandler(_request: Request, context: { params: Promise<{ eventId: string; typeId: string }> }) {
  try {
    const { eventId, typeId } = await context.params;
    await requireAttendeeGroupsAccess(eventId);
    return jsonNoStore(await previewFill(eventId, typeId));
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
