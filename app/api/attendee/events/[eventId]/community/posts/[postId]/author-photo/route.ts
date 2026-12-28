import { withRequestContext } from "@/lib/request-context";
import { communityPhotoResponse } from "@/modules/community/photo-route";
import { getCommunityPhotoAuthor } from "@/modules/community/repository";

/** A post author's opted-in photo, for someone who can read that post. */
async function getHandler(_request: Request, context: { params: Promise<{ eventId: string; postId: string }> }) {
  const { eventId, postId } = await context.params;
  return communityPhotoResponse((viewer) => getCommunityPhotoAuthor(viewer, eventId, postId));
}

export const GET = withRequestContext(getHandler);
