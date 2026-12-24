import { z } from "zod";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { ClubChatError } from "@/modules/club-chat/errors";
import { getClubChatPushSwitch, setClubChatPushEnabled } from "@/modules/club-chat/push-settings";
import { getClubChatSwitch, getClubChatTeensSwitch, setClubChatEnabled, setClubChatTeensEnabled } from "@/modules/club-chat/switch";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

/** The club groups switch: system administrators only, like the other platform-settings writes. */
async function requireSystemAdmin() {
  const { user } = await getCurrentSession();
  if (!user || user.globalRole !== "SYSTEM_ADMIN") return null;
  return user;
}

function forbidden() {
  return Response.json({ error: "SYSTEM_ADMIN_REQUIRED", message: "Only a system administrator can change the club groups switch." }, { status: 403 });
}

const bodySchema = z.union([
  z.object({ enabled: z.boolean() }).strict(),
  z.object({ pushEnabled: z.boolean() }).strict(),
  z.object({ teensEnabled: z.boolean() }).strict(),
]);

async function getHandler() {
  if (!(await requireSystemAdmin())) return forbidden();
  return Response.json({ ...await getClubChatSwitch(), ...await getClubChatPushSwitch(), ...await getClubChatTeensSwitch() });
}

async function patchHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const user = await requireSystemAdmin();
  if (!user) return forbidden();
  try {
    const input = bodySchema.parse(await request.json());
    if ("pushEnabled" in input) return Response.json(await setClubChatPushEnabled(input.pushEnabled, user.id));
    if ("teensEnabled" in input) return Response.json(await setClubChatTeensEnabled(input.teensEnabled, user.id));
    return Response.json(await setClubChatEnabled(input.enabled, user.id));
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return Response.json({ error: "INVALID_REQUEST", message: "Send {\"enabled\": true or false} {\"pushEnabled\": true or false} or {\"teensEnabled\": true or false}." }, { status: 400 });
    }
    if (error instanceof ClubChatError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
    logError("Changing the club groups switch failed", error);
    return Response.json({ error: "CLUB_CHAT_SWITCH_FAILED", message: "The switch could not be changed." }, { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);
export const PATCH = withRequestContext(patchHandler);
