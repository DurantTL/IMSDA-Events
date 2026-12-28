import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { setBadgeSharing } from "@/modules/community/points";
import { youthSocialRefusal } from "@/modules/youth-accounts/social";

/** Whether others in event communities see this account's badges. Only the account's own session changes it. */
async function patchHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const body = await request.json().catch(() => null) as { showToOthers?: unknown } | null;
    if (typeof body?.showToOthers !== "boolean") {
      return Response.json({ error: "INVALID_REQUEST", message: "Choose on or off." }, { status: 400 });
    }
    const { account, via } = await getCurrentAttendee();
    if (!account || via !== "attendee") {
      return Response.json({ error: "UNAUTHENTICATED", message: "Sign in to change this." }, { status: 401 });
    }
    // A youth account can only ever turn it off.
    const youthRefusal = body.showToOthers ? youthSocialRefusal(account) : null;
    if (youthRefusal) return youthRefusal;
    if (await attendeeSignInStepPending()) {
      return Response.json({ error: "SECOND_STEP_REQUIRED", message: "Finish two-step sign-in first." }, { status: 403 });
    }
    if (!await setBadgeSharing(account.id, body.showToOthers)) {
      return Response.json({ error: "NOT_AVAILABLE", message: "Badges can only be shown for adults." }, { status: 403 });
    }
    return Response.json({ showToOthers: body.showToOthers });
  } catch (error) {
    logError("Could not change who sees community badges", error);
    return Response.json({ error: "SERVER_ERROR", message: "That could not be saved. Please try again." }, { status: 500 });
  }
}

export const PATCH = withRequestContext(patchHandler);
