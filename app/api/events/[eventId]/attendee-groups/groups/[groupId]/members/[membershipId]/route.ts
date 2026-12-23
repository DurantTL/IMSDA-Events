import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { removeMember } from "@/modules/attendee-groups/repository";
import { withRequestContext } from "@/lib/request-context";

async function deleteHandler(request: Request, context: { params: Promise<{ eventId: string; groupId: string; membershipId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, groupId, membershipId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    await removeMember(eventId, groupId, membershipId, access.user.id);
    return jsonNoStore({ ok: true });
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const DELETE = withRequestContext(deleteHandler);
