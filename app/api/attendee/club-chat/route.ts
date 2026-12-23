import { withRequestContext } from "@/lib/request-context";
import { chatApiError, chatJson, chatMemberSession } from "@/modules/club-chat/api";
import { listChatGroups } from "@/modules/club-chat/repository";

async function getHandler() {
  try {
    const session = await chatMemberSession();
    if ("refusal" in session) return session.refusal;
    return chatJson({ groups: await listChatGroups(session.accountId) });
  } catch (error) {
    return chatApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
