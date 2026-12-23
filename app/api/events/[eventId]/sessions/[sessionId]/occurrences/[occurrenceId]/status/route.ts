import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { eventSessionsApiError, jsonNoStore, requireEventSessionsAccess } from "@/modules/event-sessions/api";
import { statusInputSchema } from "@/modules/event-sessions/domain";
import { setOccurrenceCancelled } from "@/modules/event-sessions/repository";
import { withRequestContext } from "@/lib/request-context";

async function putHandler(request: Request, context: { params: Promise<{ eventId: string; sessionId: string; occurrenceId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, sessionId, occurrenceId } = await context.params;
    const access = await requireEventSessionsAccess(eventId);
    await setOccurrenceCancelled(eventId, sessionId, occurrenceId, statusInputSchema.parse(await request.json()).cancelled, access.user.id);
    return jsonNoStore({ ok: true });
  } catch (error) {
    return eventSessionsApiError(error);
  }
}

export const PUT = withRequestContext(putHandler);
