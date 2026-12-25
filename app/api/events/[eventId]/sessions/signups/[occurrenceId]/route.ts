import { z } from "zod";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { eventSessionsApiError, jsonNoStore, requireEventSessionsAccess } from "@/modules/event-sessions/api";
import { loadRoster, staffRemoveSignup, staffSignUp } from "@/modules/event-sessions/signups";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string; occurrenceId: string }> };
const id = z.string().min(1).max(64);
const addSchema = z.object({ attendeeId: id }).strict();
const removeSchema = z.object({ signupId: id }).strict();

/** One session time's sign-ups (#207): who is on it, and staff adding or removing someone. */
async function getHandler(_request: Request, context: Context) {
  try {
    const { eventId, occurrenceId } = await context.params;
    await requireEventSessionsAccess(eventId);
    return jsonNoStore(await loadRoster(eventId, occurrenceId));
  } catch (error) {
    return eventSessionsApiError(error);
  }
}

export const GET = withRequestContext(getHandler);

async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, occurrenceId } = await context.params;
    const access = await requireEventSessionsAccess(eventId);
    const { attendeeId } = addSchema.parse(await request.json());
    await staffSignUp(eventId, occurrenceId, attendeeId, access.user.id);
    return jsonNoStore(await loadRoster(eventId, occurrenceId), 201);
  } catch (error) {
    return eventSessionsApiError(error);
  }
}

export const POST = withRequestContext(postHandler);

async function deleteHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, occurrenceId } = await context.params;
    const access = await requireEventSessionsAccess(eventId);
    const { signupId } = removeSchema.parse(await request.json());
    await staffRemoveSignup(eventId, occurrenceId, signupId, access.user.id);
    return jsonNoStore(await loadRoster(eventId, occurrenceId));
  } catch (error) {
    return eventSessionsApiError(error);
  }
}

export const DELETE = withRequestContext(deleteHandler);
