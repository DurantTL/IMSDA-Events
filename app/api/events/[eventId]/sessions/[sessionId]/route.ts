import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { eventSessionsApiError, jsonNoStore, mayChangeSessionFees, requireEventSessionsAccess } from "@/modules/event-sessions/api";
import { sessionUpdateSchema } from "@/modules/event-sessions/domain";
import { updateSession } from "@/modules/event-sessions/repository";
import { withRequestContext } from "@/lib/request-context";

async function patchHandler(request: Request, context: { params: Promise<{ eventId: string; sessionId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, sessionId } = await context.params;
    const access = await requireEventSessionsAccess(eventId);
    await updateSession(eventId, sessionId, sessionUpdateSchema.parse(await request.json()), access.user.id, mayChangeSessionFees(access));
    return jsonNoStore({ ok: true });
  } catch (error) {
    return eventSessionsApiError(error);
  }
}

export const PATCH = withRequestContext(patchHandler);
