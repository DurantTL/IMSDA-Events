import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { placeClub } from "@/modules/attendee-groups/bulk";
import { clubPlacementSchema } from "@/modules/attendee-groups/domain";
import { withRequestContext } from "@/lib/request-context";

async function postHandler(request: Request, context: { params: Promise<{ eventId: string; groupId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, groupId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    const { organizationId, ...options } = clubPlacementSchema.parse(await request.json());
    return jsonNoStore(await placeClub(eventId, groupId, organizationId, access.user.id, { ...options, canOverrideKeepApart: access.canConfigure }));
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
