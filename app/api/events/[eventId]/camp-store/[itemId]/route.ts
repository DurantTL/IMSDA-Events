import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { campStoreApiError, jsonNoStore, requireCampStoreAccess } from "@/modules/camp-store/api";
import { setItemArchived, updateItem } from "@/modules/camp-store/repository";

/** Edit, or archive/restore with a body of only `isArchived`. There is no DELETE: an item and its history are kept. */
async function patchHandler(request: Request, context: { params: Promise<{ eventId: string; itemId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, itemId } = await context.params;
    const access = await requireCampStoreAccess(eventId);
    const body: unknown = await request.json();
    const archiving = typeof body === "object" && body !== null && "isArchived" in body;
    return jsonNoStore({ item: await (archiving ? setItemArchived : updateItem)(eventId, access.user.id, itemId, body) });
  } catch (error) { return campStoreApiError(error); }
}

export const PATCH = withRequestContext(patchHandler);
