import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { assignInputSchema } from "@/modules/attendee-groups/domain";
import { assignAttendee } from "@/modules/attendee-groups/repository";
import { withRequestContext } from "@/lib/request-context";

async function postHandler(request: Request, context: { params: Promise<{ eventId: string; groupId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, groupId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    const { attendeeId, overrideReason, overrideRuleKeys } = assignInputSchema.parse(await request.json());
    return jsonNoStore(await assignAttendee(eventId, groupId, attendeeId, access.user.id, { overrideReason, overrideRuleKeys, canOverrideKeepApart: access.canConfigure }));
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
