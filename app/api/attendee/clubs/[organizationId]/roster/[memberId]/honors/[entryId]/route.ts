import { withRequestContext } from "@/lib/request-context";
import { requireHonorsVoidAccess } from "@/modules/honors/member-honor-access";
import { memberHonorApiError } from "@/modules/honors/member-honor-api-errors";
import { listMemberHonorHistory, removeMemberHonorEntry } from "@/modules/honors/member-honor-repository";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";

type RouteContext = { params: Promise<{ organizationId: string; memberId: string; entryId: string }> };

/**
 * Removes one honor entry recorded by mistake (#2163): same people as Void
 * (director or deputy), and refused with a 409 once a certificate exists for
 * the honor or its patch is already ordered (use Void then). The entry is deleted; an audit row keeps who and
 * when. Returns the refreshed history and how many not-yet-ordered patch
 * requests were withdrawn.
 */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, memberId, entryId } = await context.params;
    const actor = await requireHonorsVoidAccess(organizationId);
    const { withdrawnRequests } = await removeMemberHonorEntry(organizationId, memberId, entryId, actor);
    return Response.json({ ...(await listMemberHonorHistory(organizationId, memberId)), withdrawnRequests });
  } catch (error) {
    return memberHonorApiError(error, "Removing this honor entry");
  }
}

export const DELETE = withRequestContext(deleteHandler);
