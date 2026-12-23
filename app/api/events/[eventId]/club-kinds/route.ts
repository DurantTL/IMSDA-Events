import { z } from "zod";
import { AccessDeniedError, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { ClubKindsSettingError, saveEventClubKinds } from "@/modules/events/club-kinds-setting";
import { findActiveMembership } from "@/modules/events/repository";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string }> };

const noStore = { "Cache-Control": "no-store" };

/** Sets which kinds of club can register (#1517), for event administrators (CONFIGURE_EVENT), like the other event settings. */
async function putHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
    const clubKinds = await saveEventClubKinds(eventId, access.user.id, await request.json().catch(() => null));
    return Response.json({ clubKinds }, { headers: noStore });
  } catch (error) {
    if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status, headers: noStore });
    if (error instanceof z.ZodError) return Response.json({ error: "INVALID_CLUB_KINDS", message: error.issues[0]?.message ?? "Choose which clubs can register." }, { status: 400, headers: noStore });
    if (error instanceof ClubKindsSettingError) return Response.json({ error: error.code, message: error.message }, { status: error.code === "EVENT_NOT_FOUND" ? 404 : 409, headers: noStore });
    logError("Saving which clubs can register failed", error);
    return Response.json({ error: "SERVER_ERROR", message: "The setting couldn't be saved." }, { status: 500, headers: noStore });
  }
}

export const PUT = withRequestContext(putHandler);
