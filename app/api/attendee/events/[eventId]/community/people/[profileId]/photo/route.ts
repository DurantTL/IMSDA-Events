import { withRequestContext } from "@/lib/request-context";
import { communityPhotoResponse } from "@/modules/community/photo-route";
import { visibleProfileAccounts } from "@/modules/networking/account-repository";

/** The opted-in photo of someone on the viewer's "Who is coming" list. */
async function getHandler(_request: Request, context: { params: Promise<{ eventId: string; profileId: string }> }) {
  const { eventId, profileId } = await context.params;
  return communityPhotoResponse(async (viewer) => (await visibleProfileAccounts(viewer, eventId, [profileId])).get(profileId) ?? null);
}

export const GET = withRequestContext(getHandler);
