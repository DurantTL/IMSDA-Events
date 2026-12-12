import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireAreaCoordinatorToggleActor } from "@/modules/event-modules/scoped-toggle";
import { jsonNoStore, recognitionApiError } from "@/modules/recognitions/api-errors";
import { switchInputSchema } from "@/modules/recognitions/domain";
import { applyRecognitionsSwitch } from "@/modules/recognitions/settings";

/** An Area Coordinator switches Recognitions on or off for a published club event (#1683). Off keeps every mark. Anyone else gets "not found". */
async function putHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireAreaCoordinatorToggleActor();
    const { eventId } = await context.params;
    const { enabled } = switchInputSchema.parse(await request.json());
    return jsonNoStore(await applyRecognitionsSwitch(actor, eventId, enabled));
  } catch (error) { return recognitionApiError(error); }
}

export const PUT = withRequestContext(putHandler);
