import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { chatApiError, chatJson, chatMemberSession } from "@/modules/club-chat/api";
import { joinChatActionSchema } from "@/modules/club-chat/domain";
import { listChatGroups } from "@/modules/club-chat/repository";
import { performJoinChatAction } from "@/modules/club-chat/requests";
import { checkClubChatRateLimit } from "@/modules/rate-limit/service";

async function getHandler() {
  try {
    const session = await chatMemberSession();
    if ("refusal" in session) return session.refusal;
    return chatJson({ groups: await listChatGroups(session.accountId) });
  } catch (error) {
    return chatApiError(error);
  }
}

/** Accepting the usage agreement, and asking to join a group. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const session = await chatMemberSession();
    if ("refusal" in session) return session.refusal;
    const input = joinChatActionSchema.parse(await request.json());
    const limit = await checkClubChatRateLimit(request, session.accountId, "change");
    if (!limit.allowed) return chatJson({ error: "RATE_LIMITED", message: "That was a lot at once. Wait a few minutes and try again." }, 429);
    await performJoinChatAction(session.accountId, input, request);
    return chatJson({ ok: true });
  } catch (error) {
    return chatApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
