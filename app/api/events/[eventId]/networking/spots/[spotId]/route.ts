import { withRequestContext } from "@/lib/request-context";
import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { jsonNoStore, networkingApiError } from "@/modules/networking/api-errors";
import { updateSpot } from "@/modules/networking/staff-repository";

/** Rename or turn off a meeting spot (#87): CONFIGURE_EVENT. */
async function patchHandler(request: Request, context: { params: Promise<{ eventId: string; spotId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const params = await context.params;
    const access = await requirePermission(await getCurrentSession(), params.eventId, "CONFIGURE_EVENT", findActiveMembership);
    await updateSpot(params.eventId, params.spotId, access.user.id, await request.json());
    return jsonNoStore({ ok: true });
  } catch (error) { return networkingApiError(error); }
}

export const PATCH = withRequestContext(patchHandler);
