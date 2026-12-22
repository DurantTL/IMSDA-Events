import { withRequestContext } from "@/lib/request-context";
import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { jsonNoStore, networkingApiError } from "@/modules/networking/api-errors";
import { createSpot } from "@/modules/networking/staff-repository";

/** Add a meeting spot at this event (#87): CONFIGURE_EVENT. */
async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const params = await context.params;
    const access = await requirePermission(await getCurrentSession(), params.eventId, "CONFIGURE_EVENT", findActiveMembership);
    await createSpot(params.eventId, access.user.id, await request.json());
    return jsonNoStore({ ok: true }, 201);
  } catch (error) { return networkingApiError(error); }
}

export const POST = withRequestContext(postHandler);
