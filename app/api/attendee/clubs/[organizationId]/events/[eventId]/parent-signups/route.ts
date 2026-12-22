import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { rejectGuestClubOtherEvent } from "@/modules/club-registrations/event-gate";
import { requireParentSignupDirector } from "@/modules/parent-signups/access";
import { parentSignupApiError } from "@/modules/parent-signups/api-errors";
import { intakeActionSchema } from "@/modules/parent-signups/domain";
import { setParentIntake } from "@/modules/parent-signups/intake";

/** The director turns parent sign-up on or off, or makes a new link and key (#485). Director only. */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string; eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, eventId } = await context.params;
    const { actor } = await requireParentSignupDirector(organizationId);
    const guestBlock = await rejectGuestClubOtherEvent(organizationId, eventId);
    if (guestBlock) return guestBlock;
    const { action } = intakeActionSchema.parse(await request.json());
    return Response.json({ intake: await setParentIntake(organizationId, eventId, actor, action) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return parentSignupApiError(error, "Changing parent sign-up");
  }
}

export const POST = withRequestContext(postHandler);
