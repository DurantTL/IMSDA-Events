import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { campStoreApiError, jsonNoStore, requireCampStoreAccess } from "@/modules/camp-store/api";
import { itemHistory, recordMovement } from "@/modules/camp-store/repository";

type Context = { params: Promise<{ eventId: string; itemId: string }> };

async function getHandler(_request: Request, context: Context) {
  try {
    const { eventId, itemId } = await context.params;
    await requireCampStoreAccess(eventId);
    return jsonNoStore({ movements: await itemHistory(eventId, itemId) });
  } catch (error) { return campStoreApiError(error); }
}

async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, itemId } = await context.params;
    const access = await requireCampStoreAccess(eventId);
    const result = await recordMovement(eventId, access.user.id, itemId, await request.json());
    return jsonNoStore(result, result.replayed ? 200 : 201);
  } catch (error) { return campStoreApiError(error); }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
