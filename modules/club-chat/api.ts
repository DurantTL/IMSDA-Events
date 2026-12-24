import "server-only";

import { z } from "zod";
import { logError } from "@/lib/logger";
import { AccessDeniedError } from "@/modules/access/authorization";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { accountNeedsSignInStep } from "@/modules/attendee-accounts/sign-in-gate";
import { chatNotFound, ClubChatError } from "@/modules/club-chat/errors";
import { isClubChatEnabled } from "@/modules/club-chat/switch";
import { mayEnterClubChatAsTeen } from "@/modules/club-chat/teens";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { youthSocialRefusal } from "@/modules/youth-accounts/social";

const noStore = { "Cache-Control": "private, no-store, max-age=0" };

export const chatJson = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });

/**
 * The session part of every member route: the switch, then a signed-in attendee account past the sign-in step. The
 * repository checks eligibility and membership. Returns the account id, or the response to send.
 */
export async function chatMemberSession(): Promise<{ accountId: string } | { refusal: Response }> {
  if (!(await isClubChatEnabled())) throw chatNotFound();
  const { account, via, sessionId } = await getCurrentAttendee();
  if (!account || via !== "attendee") return { refusal: chatJson({ error: "SIGN_IN_REQUIRED", message: "Sign in to continue." }, 401) };
  const youth = youthSocialRefusal(account);
  if (youth && !(await mayEnterClubChatAsTeen(account))) return { refusal: youth };
  if ((await accountNeedsSignInStep(account.id, sessionId)) !== "OK") {
    return { refusal: chatJson({ error: "SIGN_IN_STEP_REQUIRED", message: "Finish signing in first." }, 403) };
  }
  return { accountId: account.id };
}

/** Staff routes: the switch, then a system administrator or Clubs Administrator. */
export async function requireClubGroupsStaff() {
  if (!(await isClubChatEnabled())) throw chatNotFound();
  return requireClubsAdministration("Only a Clubs Administrator or system administrator can manage club groups.");
}

export function chatApiError(error: unknown) {
  if (error instanceof z.ZodError) return chatJson({ error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "Review what you entered." }, 400);
  if (error instanceof SyntaxError) return chatJson({ error: "INVALID_JSON", message: "The request is not valid JSON." }, 400);
  if (error instanceof AccessDeniedError) return chatJson({ error: error.code, message: error.message }, error.status);
  if (error instanceof ClubChatError) return chatJson({ error: error.code, message: error.message }, error.status);
  logError("Club groups request failed", error);
  return chatJson({ error: "CLUB_CHAT_REQUEST_FAILED", message: "The request could not be completed." }, 500);
}
