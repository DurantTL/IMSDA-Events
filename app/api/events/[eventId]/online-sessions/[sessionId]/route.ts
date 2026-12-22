import { withRequestContext } from "@/lib/request-context";
import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { jsonNoStore, onlineSessionApiError } from "@/modules/online-sessions/api-errors";
import { deleteOnlineSession, loadStaffOnlineSetup, requireOnlineSessionsOn, updateOnlineSession } from "@/modules/online-sessions/repository";

type Context = { params: Promise<{ eventId: string; sessionId: string }> };

async function patchHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, sessionId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
    await requireOnlineSessionsOn(eventId);
    await updateOnlineSession(eventId, sessionId, access.user.id, await request.json());
    return jsonNoStore(await loadStaffOnlineSetup(eventId));
  } catch (error) { return onlineSessionApiError(error); }
}

async function deleteHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, sessionId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
    await requireOnlineSessionsOn(eventId);
    await deleteOnlineSession(eventId, sessionId, access.user.id);
    return jsonNoStore(await loadStaffOnlineSetup(eventId));
  } catch (error) { return onlineSessionApiError(error); }
}

export const PATCH = withRequestContext(patchHandler);
export const DELETE = withRequestContext(deleteHandler);
