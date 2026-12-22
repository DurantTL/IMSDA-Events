import { withRequestContext } from "@/lib/request-context";
import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { exhibitorApiError, jsonNoStore } from "@/modules/exhibitor-leads/api-errors";
import { updateExhibitor } from "@/modules/exhibitor-leads/staff-repository";

/** Edit, deactivate or replace the booth link of one of this event's exhibitors (#87): CONFIGURE_EVENT. */
async function patchHandler(request: Request, context: { params: Promise<{ eventId: string; exhibitorId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, exhibitorId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
    await updateExhibitor(eventId, exhibitorId, access.user.id, await request.json());
    return jsonNoStore({ ok: true });
  } catch (error) { return exhibitorApiError(error); }
}

export const PATCH = withRequestContext(patchHandler);
