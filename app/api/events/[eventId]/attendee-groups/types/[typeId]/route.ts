import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { groupTypeInputSchema } from "@/modules/attendee-groups/domain";
import { removeGroupType, updateGroupType } from "@/modules/attendee-groups/repository";
import { withRequestContext } from "@/lib/request-context";

async function patchHandler(request: Request, context: { params: Promise<{ eventId: string; typeId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, typeId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    await updateGroupType(eventId, typeId, groupTypeInputSchema.parse(await request.json()), access.user.id, access.canConfigure);
    return jsonNoStore({ ok: true });
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const PATCH = withRequestContext(patchHandler);

async function deleteHandler(request: Request, context: { params: Promise<{ eventId: string; typeId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, typeId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    await removeGroupType(eventId, typeId, access.user.id, access.canConfigure);
    return jsonNoStore({ ok: true });
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const DELETE = withRequestContext(deleteHandler);
