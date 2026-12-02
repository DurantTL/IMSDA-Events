import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { voidClubAwardCertificate } from "@/modules/club-certificates/club-award-repository";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { userAdminApiError } from "@/modules/system-admin/user-admin-api";
import { withRequestContext } from "@/lib/request-context";

/**
 * A system administrator or active Clubs Administrator withdraws one club award certificate the conference issued (#2052).
 * The check page then says it is no longer valid; the record is kept. A club's own certificate, one already withdrawn and a
 * made-up id all get the same "not found". Audited.
 */
async function postHandler(request: Request, context: { params: Promise<{ certificateId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const staff = await requireClubsAdministration();
    const { certificateId } = await context.params;
    const voided = await voidClubAwardCertificate(staff, certificateId);
    if (!voided) return Response.json({ error: "NOT_FOUND", message: "That certificate could not be found." }, { status: 404 });
    return Response.json({ voided: true });
  } catch (error) {
    return userAdminApiError(error, "Withdrawing a club award certificate");
  }
}

export const POST = withRequestContext(postHandler);
