import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { campStoreApiError, jsonNoStore, requireCampStoreAccess } from "@/modules/camp-store/api";
import { importFromMerchandise } from "@/modules/camp-store/repository";

async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requireCampStoreAccess(eventId);
    return jsonNoStore(await importFromMerchandise(eventId, access.user.id, await request.json()), 201);
  } catch (error) { return campStoreApiError(error); }
}

export const POST = withRequestContext(postHandler);
