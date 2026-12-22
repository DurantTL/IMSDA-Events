import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { campStoreApiError, jsonNoStore, requireCampStoreAccess } from "@/modules/camp-store/api";
import { createItem, listItems, listMerchandiseChoices } from "@/modules/camp-store/repository";

async function getHandler(_request: Request, context: { params: Promise<{ eventId: string }> }) {
  try {
    const { eventId } = await context.params;
    await requireCampStoreAccess(eventId);
    const [items, choices] = await Promise.all([listItems(eventId), listMerchandiseChoices(eventId)]);
    return jsonNoStore({ items, choices });
  } catch (error) { return campStoreApiError(error); }
}

async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requireCampStoreAccess(eventId);
    return jsonNoStore({ item: await createItem(eventId, access.user.id, await request.json()) }, 201);
  } catch (error) { return campStoreApiError(error); }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
