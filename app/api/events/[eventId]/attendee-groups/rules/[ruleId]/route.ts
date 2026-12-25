import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { removeRule } from "@/modules/attendee-groups/repository";
import { withRequestContext } from "@/lib/request-context";

async function deleteHandler(request: Request, context: { params: Promise<{ eventId: string; ruleId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, ruleId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    await removeRule(eventId, ruleId, access.user.id, access.canConfigure);
    return jsonNoStore({ ok: true });
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const DELETE = withRequestContext(deleteHandler);
