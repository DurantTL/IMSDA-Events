import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { campStoreApiError, jsonNoStore, requireCampStoreAccess } from "@/modules/camp-store/api";
import { updateItem } from "@/modules/camp-store/repository";

/** Edit, archive or restore. There is no DELETE: an item and its history are kept. */
async function patchHandler(request: Request, context: { params: Promise<{ eventId: string; itemId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, itemId } = await context.params;
    const access = await requireCampStoreAccess(eventId);
    return jsonNoStore({ item: await updateItem(eventId, access.user.id, itemId, await request.json()) });
  } catch (error) { return campStoreApiError(error); }
}

export const PATCH = withRequestContext(patchHandler);
