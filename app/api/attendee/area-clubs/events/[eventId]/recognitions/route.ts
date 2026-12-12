import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { jsonNoStore, recognitionApiError } from "@/modules/recognitions/api-errors";
import { createRecognition, loadRecognitionSummary, requireRecognitionsOn } from "@/modules/recognitions/repository";
import { requireAreaCoordinatorRecognitionActor } from "@/modules/recognitions/settings";

/**
 * An Area Coordinator's recognitions (#1683): the totals for their own clubs, and listing a recognition. An active grant with the
 * second sign-in step passed, on a published club event; anyone else, including staff acting as a coordinator, gets "not found".
 */
async function getHandler(_request: Request, context: { params: Promise<{ eventId: string }> }) {
  try {
    const actor = await requireAreaCoordinatorRecognitionActor();
    const { eventId } = await context.params;
    await requireRecognitionsOn(eventId, actor);
    return jsonNoStore(await loadRecognitionSummary(eventId, actor));
  } catch (error) { return recognitionApiError(error); }
}

async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireAreaCoordinatorRecognitionActor();
    const { eventId } = await context.params;
    await requireRecognitionsOn(eventId, actor);
    return jsonNoStore({ recognition: await createRecognition(eventId, actor, await request.json()) }, 201);
  } catch (error) { return recognitionApiError(error); }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
