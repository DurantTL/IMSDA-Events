import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireClubLeaderViewer } from "@/modules/club-forms/access";
import { clubFormApiError, readClubFormJson } from "@/modules/club-forms/api-errors";
import { requestClubFormDeletion } from "@/modules/club-forms/deletion-requests";

type RouteContext = { params: Promise<{ organizationId: string; submissionId: string }> };

/** A director or deputy asks, with a reason, for a filled form that holds private answers to be deleted. A Clubs Administrator decides. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, submissionId } = await context.params;
    const viewer = await requireClubLeaderViewer(organizationId);
    const result = await requestClubFormDeletion(viewer, organizationId, submissionId, await readClubFormJson(request));
    return Response.json({ ok: true, id: result.id }, { status: 201, headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Asking to delete a filled club form");
  }
}

export const POST = withRequestContext(postHandler);
