import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { memberHonorApiError } from "@/modules/honors/member-honor-api-errors";
import { removeMemberHonorEntryAsStaff } from "@/modules/honors/member-honor-repository";
import { requireClubsAdministration } from "@/modules/organizations/access";

type RouteContext = { params: Promise<{ entryId: string }> };

/**
 * Staff removal of one honor entry by id (#2163), with the same access as the
 * staff void (system administrators and Clubs Administrators) and no
 * recording-club check. Refused with a 409 once a certificate exists.
 */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const user = await requireClubsAdministration();
    const { entryId } = await context.params;
    const { withdrawnRequests } = await removeMemberHonorEntryAsStaff(entryId, user.id);
    return Response.json({ removed: true, withdrawnRequests });
  } catch (error) {
    return memberHonorApiError(error, "Removing this honor entry");
  }
}

export const DELETE = withRequestContext(deleteHandler);
