import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { groupTypeInputSchema } from "@/modules/attendee-groups/domain";
import { createGroupType } from "@/modules/attendee-groups/repository";
import { withRequestContext } from "@/lib/request-context";

async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    return jsonNoStore(await createGroupType(eventId, groupTypeInputSchema.parse(await request.json()), access.user.id, access.canConfigure), 201);
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
