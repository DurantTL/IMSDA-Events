import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { placeRegistration } from "@/modules/attendee-groups/bulk";
import { registrationPlacementSchema } from "@/modules/attendee-groups/domain";
import { withRequestContext } from "@/lib/request-context";

async function postHandler(request: Request, context: { params: Promise<{ eventId: string; groupId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, groupId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    const { registrationId, ...options } = registrationPlacementSchema.parse(await request.json());
    return jsonNoStore(await placeRegistration(eventId, groupId, registrationId, access.user.id, { ...options, canOverrideKeepApart: access.canConfigure }));
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
