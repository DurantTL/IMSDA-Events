import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { removeLinkedRosterPhotoByAccount } from "@/modules/profile-photos/member-photos";
import { photoErrorResponse } from "@/modules/profile-photos/upload-request";

type RouteContext = { params: Promise<{ memberId: string }> };

/**
 * A person with an account removes a photo a club director added for their roster row (#1640). Checked on the server: the
 * signed-in account must be linked to the row's person. Anything else is the same "not found" as a missing photo.
 */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { account, via } = await getCurrentAttendee();
    if (!account || via !== "attendee") {
      return Response.json({ error: "UNAUTHENTICATED", message: "Sign in to change your photo." }, { status: 401 });
    }
    if (await attendeeSignInStepPending()) {
      return Response.json({ error: "SECOND_STEP_REQUIRED", message: "Finish two-step sign-in first." }, { status: 403 });
    }
    const { memberId } = await context.params;
    const removed = await removeLinkedRosterPhotoByAccount(account.id, memberId);
    return Response.json({ removed });
  } catch (error) {
    return photoErrorResponse(error, "Removing a director-added photo");
  }
}

export const DELETE = withRequestContext(deleteHandler);
