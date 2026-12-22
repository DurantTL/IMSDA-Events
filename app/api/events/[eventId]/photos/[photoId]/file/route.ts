import { withRequestContext } from "@/lib/request-context";
import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffEventPhotoFile } from "@/modules/event-photos/repository";
import { eventPhotoApiError, photoFileResponse, photoSize } from "@/modules/event-photos/route-support";
import { findActiveMembership } from "@/modules/events/repository";

/** A photo for the staff member reviewing it (#314). */
async function getHandler(request: Request, context: { params: Promise<{ eventId: string; photoId: string }> }) {
  try {
    const { eventId, photoId } = await context.params;
    await requirePermission(await getCurrentSession(), eventId, "MANAGE_COMMUNICATIONS", findActiveMembership);
    return await photoFileResponse(await staffEventPhotoFile(eventId, photoId, photoSize(request)));
  } catch (error) {
    return eventPhotoApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
