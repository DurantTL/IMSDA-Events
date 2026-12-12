import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireClubLeaderViewer } from "@/modules/club-forms/access";
import { clubFormApiError, readClubFormJson } from "@/modules/club-forms/api-errors";
import { deleteOuting, updateOuting } from "@/modules/club-forms/outings";

type RouteContext = { params: Promise<{ organizationId: string; outingId: string }> };

const noStore = { "Cache-Control": "private, no-store, max-age=0" };

/** Changes an outing's details and questions (#2146). Once a slip has been sent it is locked and answers 409. */
async function patchHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, outingId } = await context.params;
    const viewer = await requireClubLeaderViewer(organizationId);
    await updateOuting(viewer, organizationId, outingId, await readClubFormJson(request));
    return Response.json({ outing: { id: outingId } }, { headers: noStore });
  } catch (error) {
    return clubFormApiError(error, "Changing an outing permission slip");
  }
}

/** Deletes an outing no family has signed (#2146). One with a signed slip answers 409: close it instead. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, outingId } = await context.params;
    const viewer = await requireClubLeaderViewer(organizationId);
    const { deletedLinks } = await deleteOuting(viewer, organizationId, outingId);
    return Response.json({ ok: true, deletedLinks }, { headers: noStore });
  } catch (error) {
    return clubFormApiError(error, "Deleting an outing permission slip");
  }
}

export const PATCH = withRequestContext(patchHandler);
export const DELETE = withRequestContext(deleteHandler);
