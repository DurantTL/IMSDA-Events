import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { rejectGuestClubOtherEvent } from "@/modules/club-registrations/event-gate";
import { requireParentSignupDirector } from "@/modules/parent-signups/access";
import { parentSignupApiError } from "@/modules/parent-signups/api-errors";
import { revokeParentInvitation } from "@/modules/parent-signups/invitations";

/** The director cancels a parent completion link (#485). Director only. */
async function deleteHandler(request: Request, context: { params: Promise<{ organizationId: string; eventId: string; invitationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, eventId, invitationId } = await context.params;
    const { actor } = await requireParentSignupDirector(organizationId);
    const guestBlock = await rejectGuestClubOtherEvent(organizationId, eventId);
    if (guestBlock) return guestBlock;
    return Response.json(await revokeParentInvitation(organizationId, eventId, actor, invitationId), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return parentSignupApiError(error, "Cancelling a parent completion link");
  }
}

export const DELETE = withRequestContext(deleteHandler);
