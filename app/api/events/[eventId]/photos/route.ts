import { withRequestContext } from "@/lib/request-context";
import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { staffEventPhotoActionSchema } from "@/modules/event-photos/domain";
import {
  approveEventPhoto,
  dismissEventPhotoTakedown,
  rejectEventPhoto,
  removeEventPhoto,
} from "@/modules/event-photos/repository";
import { eventPhotoApiError, photoJson } from "@/modules/event-photos/route-support";
import { refuseIfEventArchived } from "@/modules/events/archived-read-only-guard";
import { findActiveMembership } from "@/modules/events/repository";

/** Staff review of event photos and takedown requests (#314): the same permission as community moderation. */
async function patchHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "MANAGE_COMMUNICATIONS", findActiveMembership);
    const input = staffEventPhotoActionSchema.parse(await readJsonWithLimit(request, 8 * 1_024));
    // Taking a photo down or rejecting it stays available on an archived event (#159); sharing or keeping one does not.
    if (input.action === "APPROVE" || input.action === "DISMISS_TAKEDOWN") {
      const archived = await refuseIfEventArchived(eventId);
      if (archived) return archived;
    }
    switch (input.action) {
      case "APPROVE":
        await approveEventPhoto(eventId, access.user.id, input);
        break;
      case "REJECT":
        await rejectEventPhoto(eventId, access.user.id, input.photoId);
        break;
      case "REMOVE":
        await removeEventPhoto(eventId, access.user.id, input.photoId);
        break;
      case "DISMISS_TAKEDOWN":
        await dismissEventPhotoTakedown(eventId, access.user.id, input.takedownId);
        break;
    }
    return photoJson({ ok: true });
  } catch (error) {
    return eventPhotoApiError(error);
  }
}

export const PATCH = withRequestContext(patchHandler);
