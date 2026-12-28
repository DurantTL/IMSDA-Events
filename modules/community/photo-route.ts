import "server-only";

import { logError } from "@/lib/logger";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { noSharedPhoto, sharedPhotoResponse } from "@/modules/profile-photos/shared-photos";
import { youthSocialRefusal } from "@/modules/youth-accounts/social";

type Viewer = { id: string; verifiedEmail: string; displayName: string };

/**
 * The community's photo routes: the same signed-in attendee as the rest of the community, then the route's own check of
 * whose photo this viewer may ask for. Every refusal past sign-in reads as "no photo".
 */
export async function communityPhotoResponse(findOwner: (viewer: Viewer) => Promise<string | null>) {
  try {
    const current = await getCurrentAttendee();
    if (current.via !== "attendee" || !current.account || youthSocialRefusal(current.account) || await attendeeSignInStepPending()) {
      return noSharedPhoto();
    }
    return await sharedPhotoResponse(await findOwner(current.account));
  } catch (error) {
    if ((error as { code?: unknown }).code !== "COMMUNITY_NOT_FOUND") logError("Opening a community member photo failed.", error);
    return noSharedPhoto();
  }
}
