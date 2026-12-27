import { withRequestContext } from "@/lib/request-context";
import { chatApiError, chatJson, chatMemberSession } from "@/modules/club-chat/api";
import { searchChatMessages } from "@/modules/club-chat/repository";
import { checkClubChatRateLimit } from "@/modules/rate-limit/service";

type Context = { params: Promise<{ groupId: string }> };

async function getHandler(request: Request, context: Context) {
  try {
    const session = await chatMemberSession();
    if ("refusal" in session) return session.refusal;
    const limit = await checkClubChatRateLimit(request, session.accountId, "search");
    if (!limit.allowed) return chatJson({ error: "RATE_LIMITED", message: "That was a lot of searching. Wait a few minutes and try again." }, 429);
    const { groupId } = await context.params;
    const query = new URL(request.url).searchParams;
    return chatJson(await searchChatMessages(session.accountId, groupId, query.get("q") ?? "", query.get("before")));
  } catch (error) {
    return chatApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
