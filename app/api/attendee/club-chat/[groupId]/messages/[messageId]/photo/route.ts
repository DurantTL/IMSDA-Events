import { withRequestContext } from "@/lib/request-context";
import { chatMemberSession } from "@/modules/club-chat/api";
import { getChatPhotoAuthor } from "@/modules/club-chat/repository";
import { noSharedPhoto, sharedPhotoResponse } from "@/modules/profile-photos/shared-photos";

type Context = { params: Promise<{ groupId: string; messageId: string }> };

/** A message author's opted-in photo, for a member who can read that message. Every refusal reads as "no photo". */
async function getHandler(_request: Request, context: Context) {
  try {
    const session = await chatMemberSession();
    if ("refusal" in session) return noSharedPhoto();
    const { groupId, messageId } = await context.params;
    return await sharedPhotoResponse(await getChatPhotoAuthor(session.accountId, groupId, messageId));
  } catch {
    return noSharedPhoto();
  }
}

export const GET = withRequestContext(getHandler);
