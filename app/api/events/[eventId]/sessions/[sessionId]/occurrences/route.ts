import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { eventSessionsApiError, jsonNoStore, requireEventSessionsAccess } from "@/modules/event-sessions/api";
import { occurrenceInputSchema } from "@/modules/event-sessions/domain";
import { createOccurrence } from "@/modules/event-sessions/repository";
import { withRequestContext } from "@/lib/request-context";

async function postHandler(request: Request, context: { params: Promise<{ eventId: string; sessionId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, sessionId } = await context.params;
    const access = await requireEventSessionsAccess(eventId);
    return jsonNoStore(await createOccurrence(eventId, sessionId, occurrenceInputSchema.parse(await request.json()), access.user.id), 201);
  } catch (error) {
    return eventSessionsApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
