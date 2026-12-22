import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { rejectGuestClubOtherEvent } from "@/modules/club-registrations/event-gate";
import { requireParentSignupDirector } from "@/modules/parent-signups/access";
import { parentSignupApiError } from "@/modules/parent-signups/api-errors";
import { invitationCreateSchema } from "@/modules/parent-signups/domain";
import { createParentInvitation } from "@/modules/parent-signups/invitations";

/** The director makes a private link for one child's parent (#485). Director only. */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string; eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, eventId } = await context.params;
    const { actor } = await requireParentSignupDirector(organizationId);
    const guestBlock = await rejectGuestClubOtherEvent(organizationId, eventId);
    if (guestBlock) return guestBlock;
    const { rosterMemberId } = invitationCreateSchema.parse(await request.json());
    return Response.json(await createParentInvitation(organizationId, eventId, actor, rosterMemberId), { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return parentSignupApiError(error, "Making a parent completion link");
  }
}

export const POST = withRequestContext(postHandler);
