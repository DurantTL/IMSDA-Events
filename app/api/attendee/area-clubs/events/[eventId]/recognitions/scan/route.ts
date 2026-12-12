import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { jsonNoStore, recognitionApiError } from "@/modules/recognitions/api-errors";
import { passInputSchema } from "@/modules/recognitions/domain";
import { requireRecognitionsOn, resolveRecognitionPass } from "@/modules/recognitions/repository";
import { requireAreaCoordinatorRecognitionActor } from "@/modules/recognitions/settings";

/** An Area Coordinator scans a pass to find the person to mark (#1683): the same signed pass as check-in, limited to the coordinator's own clubs. */
async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireAreaCoordinatorRecognitionActor();
    const { eventId } = await context.params;
    await requireRecognitionsOn(eventId, actor);
    const { pass } = passInputSchema.parse(await request.json());
    return jsonNoStore({ person: await resolveRecognitionPass(eventId, pass, actor) });
  } catch (error) { return recognitionApiError(error); }
}

export const POST = withRequestContext(postHandler);
