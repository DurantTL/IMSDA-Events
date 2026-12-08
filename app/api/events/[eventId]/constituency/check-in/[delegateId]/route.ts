import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { constituencyApiError } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { undoCheckIn } from "@/modules/constituency-session/checkin-repository";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string; delegateId: string }> };

/** Undoes one delegate's check-in (#2047, slice 2), and lets go of the seat an alternate held. Undoing twice changes nothing. */
async function deleteHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, delegateId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    return Response.json(await undoCheckIn(eventId, actor.id, delegateId), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return constituencyApiError(error, "Undoing the check-in");
  }
}

export const DELETE = withRequestContext(deleteHandler);
