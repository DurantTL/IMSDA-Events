import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { groupInputSchema } from "@/modules/attendee-groups/domain";
import { loadRoster, removeGroup, updateGroup } from "@/modules/attendee-groups/repository";
import { loadRosterExtras } from "@/modules/attendee-groups/roster-extras";
import { withRequestContext } from "@/lib/request-context";

async function getHandler(_request: Request, context: { params: Promise<{ eventId: string; groupId: string }> }) {
  try {
    const { eventId, groupId } = await context.params;
    await requireAttendeeGroupsAccess(eventId);
    return jsonNoStore(await loadRoster(eventId, groupId, (ids) => loadRosterExtras(eventId, ids, { room: true })));
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const GET = withRequestContext(getHandler);

async function patchHandler(request: Request, context: { params: Promise<{ eventId: string; groupId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, groupId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    await updateGroup(eventId, groupId, groupInputSchema.parse(await request.json()), access.user.id);
    return jsonNoStore({ ok: true });
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const PATCH = withRequestContext(patchHandler);

async function deleteHandler(request: Request, context: { params: Promise<{ eventId: string; groupId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, groupId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    await removeGroup(eventId, groupId, access.user.id);
    return jsonNoStore({ ok: true });
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const DELETE = withRequestContext(deleteHandler);
