import { withRequestContext } from "@/lib/request-context";
import { jsonNoStore, recognitionApiError } from "@/modules/recognitions/api-errors";
import { searchQuerySchema } from "@/modules/recognitions/domain";
import { requireRecognitionsOn, searchRecognitionAttendees } from "@/modules/recognitions/repository";
import { requireAreaCoordinatorRecognitionActor } from "@/modules/recognitions/settings";

/** List or search the attendees of the coordinator's own clubs by name, to mark one (#1683). Names and club only. */
async function getHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  try {
    const actor = await requireAreaCoordinatorRecognitionActor();
    const { eventId } = await context.params;
    await requireRecognitionsOn(eventId, actor);
    const url = new URL(request.url);
    const query = searchQuerySchema.parse(url.searchParams.get("q") ?? "");
    const page = Number(url.searchParams.get("page") ?? "1");
    return jsonNoStore(await searchRecognitionAttendees(eventId, query, Number.isFinite(page) ? page : 1, actor));
  } catch (error) { return recognitionApiError(error); }
}

export const GET = withRequestContext(getHandler);
