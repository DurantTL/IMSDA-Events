import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { chatApiError, chatJson, chatMemberSession } from "@/modules/club-chat/api";
import { pushActionSchema } from "@/modules/club-chat/domain";
import { chatNotFound } from "@/modules/club-chat/errors";
import { performPushAction } from "@/modules/club-chat/push";
import { listChatGroups } from "@/modules/club-chat/repository";
import { checkClubChatRateLimit } from "@/modules/rate-limit/service";

/** This browser's club group notifications: turn on, check, turn off. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const session = await chatMemberSession();
    if ("refusal" in session) return session.refusal;
    const { sessionId } = await getCurrentAttendee();
    if (!sessionId) throw chatNotFound();
    const input = pushActionSchema.parse(await request.json());
    const limit = await checkClubChatRateLimit(request, session.accountId, "change");
    if (!limit.allowed) return chatJson({ error: "RATE_LIMITED", message: "That was a lot at once. Wait a few minutes and try again." }, 429);
    // Turning on needs a group this account can use now; turning off never does.
    if (input.action === "SUBSCRIBE" && (await listChatGroups(session.accountId)).length === 0) throw chatNotFound();
    return chatJson(await performPushAction(session.accountId, sessionId, input));
  } catch (error) {
    return chatApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
