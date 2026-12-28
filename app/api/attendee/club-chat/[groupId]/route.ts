import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { chatApiError, chatJson, chatMemberSession } from "@/modules/club-chat/api";
import { memberChatActionSchema } from "@/modules/club-chat/domain";
import { getChatConversation, performMemberChatAction } from "@/modules/club-chat/repository";
import { checkClubChatRateLimit } from "@/modules/rate-limit/service";

type Context = { params: Promise<{ groupId: string }> };

async function getHandler(request: Request, context: Context) {
  try {
    const session = await chatMemberSession();
    if ("refusal" in session) return session.refusal;
    const { groupId } = await context.params;
    const query = new URL(request.url).searchParams;
    const check = query.get("check")?.split(",").filter(Boolean);
    return chatJson(await getChatConversation(session.accountId, groupId, { before: query.get("before"), from: query.get("from"), check }));
  } catch (error) {
    return chatApiError(error);
  }
}

async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const session = await chatMemberSession();
    if ("refusal" in session) return session.refusal;
    const { groupId } = await context.params;
    const input = memberChatActionSchema.parse(await request.json());
    const kind = input.action === "SEND" ? "message" : input.action === "REACT" ? "reaction" : input.action === "REPORT" ? "report" : "change";
    const limit = await checkClubChatRateLimit(request, session.accountId, kind);
    if (!limit.allowed) return chatJson({ error: "RATE_LIMITED", message: "That was a lot at once. Wait a few minutes and try again." }, 429);
    await performMemberChatAction(session.accountId, groupId, input);
    return chatJson({ ok: true });
  } catch (error) {
    return chatApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
