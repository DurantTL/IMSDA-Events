import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError, readClubFormJson } from "@/modules/club-forms/api-errors";
import { approveClubFormDeletion } from "@/modules/club-forms/deletion-requests";
import { requireClubsAdministration } from "@/modules/organizations/access";

type RouteContext = { params: Promise<{ requestId: string }> };

/** A Clubs Administrator or system administrator approves a director's request: the form and its link are deleted. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const admin = await requireClubsAdministration();
    const { requestId } = await context.params;
    const { deleted } = await approveClubFormDeletion(admin, requestId, await readClubFormJson(request));
    return Response.json({ ok: true, deleted }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Deciding a club form deletion request");
  }
}

export const POST = withRequestContext(postHandler);
