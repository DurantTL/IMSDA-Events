import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { jsonNoStore, recognitionApiError } from "@/modules/recognitions/api-errors";
import { requireRecognitionsOn, updateRecognition } from "@/modules/recognitions/repository";
import { requireAreaCoordinatorRecognitionActor } from "@/modules/recognitions/settings";

/** An Area Coordinator renames a recognition or switches it off or on (#1683). Marks are kept; audited under the coordinator's account. */
async function patchHandler(request: Request, context: { params: Promise<{ eventId: string; recognitionId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireAreaCoordinatorRecognitionActor();
    const { eventId, recognitionId } = await context.params;
    await requireRecognitionsOn(eventId, actor);
    return jsonNoStore({ recognition: await updateRecognition(eventId, recognitionId, actor, await request.json()) });
  } catch (error) { return recognitionApiError(error); }
}

export const PATCH = withRequestContext(patchHandler);
