import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { requireClubUnitsAccess } from "@/modules/club-units/access";
import { clubUnitApiError } from "@/modules/club-units/api-errors";
import { assignClubUnitMember } from "@/modules/club-units/repository";
import { clubUnitAssignSchema } from "@/modules/club-units/schemas";
import { withRequestContext } from "@/lib/request-context";

/**
 * The director or deputy places a roster member in a unit, or takes them out of theirs with `unitId` null (#1690). A member is
 * in at most one unit, so placing one moves them. Audited.
 */
async function putHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { actor } = await requireClubUnitsAccess(organizationId);
    const input = clubUnitAssignSchema.parse(await readRosterJson(request));
    await assignClubUnitMember(organizationId, input.memberId, input.unitId, actor);
    return Response.json({ memberId: input.memberId, unitId: input.unitId });
  } catch (error) {
    return clubUnitApiError(error, "Placing a member in a unit");
  }
}

export const PUT = withRequestContext(putHandler);
