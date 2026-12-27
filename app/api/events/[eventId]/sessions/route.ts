import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { eventSessionsApiError, jsonNoStore, mayChangeSessionFees, requireEventSessionsAccess } from "@/modules/event-sessions/api";
import { sessionInputSchema } from "@/modules/event-sessions/domain";
import { createSession, loadSchedule } from "@/modules/event-sessions/repository";
import { withRequestContext } from "@/lib/request-context";

async function getHandler(_request: Request, context: { params: Promise<{ eventId: string }> }) {
  try {
    const { eventId } = await context.params;
    await requireEventSessionsAccess(eventId);
    return jsonNoStore(await loadSchedule(eventId));
  } catch (error) {
    return eventSessionsApiError(error);
  }
}

export const GET = withRequestContext(getHandler);

async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requireEventSessionsAccess(eventId);
    return jsonNoStore(await createSession(eventId, sessionInputSchema.parse(await request.json()), access.user.id, mayChangeSessionFees(access)), 201);
  } catch (error) {
    return eventSessionsApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
