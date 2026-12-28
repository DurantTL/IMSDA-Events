import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { applyMoves } from "@/modules/attendee-groups/bulk";
import { applyMovesSchema } from "@/modules/attendee-groups/domain";
import { withRequestContext } from "@/lib/request-context";

async function postHandler(request: Request, context: { params: Promise<{ eventId: string; typeId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, typeId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    const { moves } = applyMovesSchema.parse(await request.json());
    return jsonNoStore(await applyMoves(eventId, typeId, moves, access.user.id));
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
