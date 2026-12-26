import { z } from "zod";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { eventSessionsApiError, jsonNoStore, requireSignupSettingAccess } from "@/modules/event-sessions/api";
import { setSignupOpen } from "@/modules/event-sessions/signups";
import { withRequestContext } from "@/lib/request-context";

const inputSchema = z.object({ open: z.boolean() }).strict();

/** Opens or closes session sign-up on private registration pages (#207). */
async function putHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requireSignupSettingAccess(eventId);
    const { open } = inputSchema.parse(await request.json());
    await setSignupOpen(eventId, open, access.user.id);
    return jsonNoStore({ open });
  } catch (error) {
    return eventSessionsApiError(error);
  }
}

export const PUT = withRequestContext(putHandler);
