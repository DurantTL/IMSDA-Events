import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { waitlistInputSchema } from "@/modules/attendee-groups/domain";
import { addToWaitlist } from "@/modules/attendee-groups/repository";
import { withRequestContext } from "@/lib/request-context";

async function postHandler(request: Request, context: { params: Promise<{ eventId: string; groupId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, groupId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    await addToWaitlist(eventId, groupId, waitlistInputSchema.parse(await request.json()).attendeeId, access.user.id);
    return jsonNoStore({ ok: true }, 201);
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
