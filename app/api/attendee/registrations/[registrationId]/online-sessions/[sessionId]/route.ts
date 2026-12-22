import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { openLinkForAttendee } from "@/modules/online-sessions/access";
import { attendeeLinkJson, linkAccessResponse, linkFailureResponse } from "@/modules/online-sessions/attendee-response";
import { attendeeLinkRequestSchema } from "@/modules/online-sessions/domain";

/** Join or watch a recording from a signed-in attendee account (#86). Staff acting as an attendee are refused. */
async function postHandler(request: Request, context: { params: Promise<{ registrationId: string; sessionId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { account, via } = await getCurrentAttendee();
    if (!account) return attendeeLinkJson({ error: "SIGN_IN_REQUIRED", message: "Sign in to join." }, 401);
    if (via !== "attendee") {
      return attendeeLinkJson({ error: "ACT_AS_NOT_ALLOWED", message: "Switch to your attendee account to join." }, 403);
    }
    if (await attendeeSignInStepPending()) {
      return attendeeLinkJson({ error: "SECOND_STEP_REQUIRED", message: "Finish two-step sign-in to join." }, 403);
    }
    const { registrationId, sessionId } = await context.params;
    const { kind } = attendeeLinkRequestSchema.parse(await request.json());
    return linkAccessResponse(await openLinkForAttendee(account.verifiedEmail, registrationId, sessionId, kind));
  } catch (error) { return linkFailureResponse(error); }
}

export const POST = withRequestContext(postHandler);
