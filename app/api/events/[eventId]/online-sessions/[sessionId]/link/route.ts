import { withRequestContext } from "@/lib/request-context";
import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { jsonNoStore, onlineSessionApiError } from "@/modules/online-sessions/api-errors";
import { staffLinkRequestSchema } from "@/modules/online-sessions/domain";
import { requireOnlineSessionsOn, revealLink } from "@/modules/online-sessions/repository";

/** "Show link" (#86): a POST that returns one named link to event setup staff, never cached, and audited. */
async function postHandler(request: Request, context: { params: Promise<{ eventId: string; sessionId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, sessionId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
    await requireOnlineSessionsOn(eventId);
    const { kind } = staffLinkRequestSchema.parse(await request.json());
    return jsonNoStore({ url: await revealLink(eventId, sessionId, access.user.id, kind) });
  } catch (error) { return onlineSessionApiError(error); }
}

export const POST = withRequestContext(postHandler);
