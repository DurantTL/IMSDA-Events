import { z } from "zod";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { ClubMemberPhotosSwitchError, getClubMemberPhotosSwitch, setClubMemberPhotosEnabled } from "@/modules/profile-photos/switch";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

/** The director-added member photos switch (#1640): system administrators only, like the other platform-settings writes. */
async function requireSystemAdmin() {
  const { user } = await getCurrentSession();
  if (!user || user.globalRole !== "SYSTEM_ADMIN") return null;
  return user;
}

function forbidden() {
  return Response.json(
    { error: "SYSTEM_ADMIN_REQUIRED", message: "Only a system administrator can change the member photos switch." },
    { status: 403 },
  );
}

const bodySchema = z.object({ enabled: z.boolean() }).strict();

async function getHandler() {
  if (!(await requireSystemAdmin())) return forbidden();
  return Response.json(await getClubMemberPhotosSwitch());
}

async function patchHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const user = await requireSystemAdmin();
  if (!user) return forbidden();
  try {
    const input = bodySchema.parse(await request.json());
    return Response.json(await setClubMemberPhotosEnabled(input.enabled, user.id));
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return Response.json({ error: "INVALID_REQUEST", message: "Send {\"enabled\": true} or {\"enabled\": false}." }, { status: 400 });
    }
    if (error instanceof ClubMemberPhotosSwitchError) {
      return Response.json({ error: error.code, message: error.message }, { status: 409 });
    }
    logError("Changing the member photos switch failed", error);
    return Response.json({ error: "CLUB_MEMBER_PHOTOS_UPDATE_FAILED", message: "The switch could not be changed." }, { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);
export const PATCH = withRequestContext(patchHandler);
