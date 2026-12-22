import { withRequestContext } from "@/lib/request-context";
import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { jsonNoStore, onlineSessionApiError } from "@/modules/online-sessions/api-errors";
import { loadStaffOnlineSetup, requireOnlineSessionsOn, saveOnlineSettings } from "@/modules/online-sessions/repository";

async function putHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
    await requireOnlineSessionsOn(eventId);
    await saveOnlineSettings(eventId, access.user.id, await request.json());
    return jsonNoStore(await loadStaffOnlineSetup(eventId));
  } catch (error) { return onlineSessionApiError(error); }
}

export const PUT = withRequestContext(putHandler);
