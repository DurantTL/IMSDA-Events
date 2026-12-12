import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { jsonNoStore, recognitionApiError } from "@/modules/recognitions/api-errors";
import { markInputSchema } from "@/modules/recognitions/domain";
import { markRecognition, requireRecognitionsOn, undoRecognition } from "@/modules/recognitions/repository";
import { requireAreaCoordinatorRecognitionActor } from "@/modules/recognitions/settings";

/**
 * An Area Coordinator marks and undoes a recognition (#1683): their one narrow write. Only for a person in the clubs of the
 * ministries on their grant, on a published club event; audited under the coordinator's account.
 */
async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireAreaCoordinatorRecognitionActor();
    const { eventId } = await context.params;
    await requireRecognitionsOn(eventId, actor);
    const { attendeeId, recognitionId } = markInputSchema.parse(await request.json());
    const result = await markRecognition(eventId, attendeeId, recognitionId, actor);
    return jsonNoStore({ ok: true, ...result }, 201);
  } catch (error) { return recognitionApiError(error); }
}

async function deleteHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireAreaCoordinatorRecognitionActor();
    const { eventId } = await context.params;
    await requireRecognitionsOn(eventId, actor);
    const { attendeeId, recognitionId } = markInputSchema.parse(await request.json());
    const result = await undoRecognition(eventId, attendeeId, recognitionId, actor);
    return jsonNoStore({ ok: true, ...result });
  } catch (error) { return recognitionApiError(error); }
}

export const POST = withRequestContext(postHandler);
export const DELETE = withRequestContext(deleteHandler);
