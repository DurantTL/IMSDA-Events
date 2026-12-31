import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireHonorPermission } from "@/modules/honors/access";
import { instructorApiError, instructorInviteAllSchema } from "@/modules/honors/instructor-api";
import { inviteUninvitedHonorInstructors } from "@/modules/honors/instructor-repository";

/** Staff email a first invite to the listed instructors they confirmed. CONFIGURE_EVENT on this event. */
async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requireHonorPermission(eventId);
    const { instructorIds } = instructorInviteAllSchema.parse(await request.json());
    return Response.json(await inviteUninvitedHonorInstructors(eventId, instructorIds, access.user.id));
  } catch (error) {
    return instructorApiError(error, "Sending instructor invites");
  }
}

export const POST = withRequestContext(postHandler);
