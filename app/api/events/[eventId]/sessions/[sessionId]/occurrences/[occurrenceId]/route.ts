import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { eventSessionsApiError, jsonNoStore, requireEventSessionsAccess } from "@/modules/event-sessions/api";
import { occurrenceUpdateSchema } from "@/modules/event-sessions/domain";
import { updateOccurrence } from "@/modules/event-sessions/repository";
import { withRequestContext } from "@/lib/request-context";

async function patchHandler(request: Request, context: { params: Promise<{ eventId: string; sessionId: string; occurrenceId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, sessionId, occurrenceId } = await context.params;
    const access = await requireEventSessionsAccess(eventId);
    await updateOccurrence(eventId, sessionId, occurrenceId, occurrenceUpdateSchema.parse(await request.json()), access.user.id);
    return jsonNoStore({ ok: true });
  } catch (error) {
    return eventSessionsApiError(error);
  }
}

export const PATCH = withRequestContext(patchHandler);
