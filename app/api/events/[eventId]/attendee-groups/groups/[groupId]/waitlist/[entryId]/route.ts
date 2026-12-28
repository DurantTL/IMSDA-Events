import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { removeFromWaitlist } from "@/modules/attendee-groups/repository";
import { withRequestContext } from "@/lib/request-context";

async function deleteHandler(request: Request, context: { params: Promise<{ eventId: string; groupId: string; entryId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, groupId, entryId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    await removeFromWaitlist(eventId, groupId, entryId, access.user.id);
    return jsonNoStore({ ok: true });
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const DELETE = withRequestContext(deleteHandler);
