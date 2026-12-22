import { withRequestContext } from "@/lib/request-context";
import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { exhibitorApiError, jsonNoStore } from "@/modules/exhibitor-leads/api-errors";
import { createExhibitor } from "@/modules/exhibitor-leads/staff-repository";

/** Add an exhibitor (#87): event administrators and system administrators (CONFIGURE_EVENT). */
async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
    return jsonNoStore(await createExhibitor(eventId, access.user.id, await request.json()), 201);
  } catch (error) { return exhibitorApiError(error); }
}

export const POST = withRequestContext(postHandler);
