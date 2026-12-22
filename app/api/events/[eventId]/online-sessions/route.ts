import { withRequestContext } from "@/lib/request-context";
import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { jsonNoStore, onlineSessionApiError } from "@/modules/online-sessions/api-errors";
import { createOnlineSession, loadStaffOnlineSetup, requireOnlineSessionsOn } from "@/modules/online-sessions/repository";

/** Online sessions (#86): event setup (CONFIGURE_EVENT), and only while the module is on. Responses never carry a link. */
async function getHandler(_request: Request, context: { params: Promise<{ eventId: string }> }) {
  try {
    const { eventId } = await context.params;
    await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
    await requireOnlineSessionsOn(eventId);
    return jsonNoStore(await loadStaffOnlineSetup(eventId));
  } catch (error) { return onlineSessionApiError(error); }
}

async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
    await requireOnlineSessionsOn(eventId);
    await createOnlineSession(eventId, access.user.id, await request.json());
    return jsonNoStore(await loadStaffOnlineSetup(eventId), 201);
  } catch (error) { return onlineSessionApiError(error); }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
