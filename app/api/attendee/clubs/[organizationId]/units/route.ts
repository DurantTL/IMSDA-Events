import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { requireClubUnitsAccess } from "@/modules/club-units/access";
import { clubUnitApiError } from "@/modules/club-units/api-errors";
import { createClubUnit } from "@/modules/club-units/repository";
import { clubUnitCreateSchema } from "@/modules/club-units/schemas";
import { withRequestContext } from "@/lib/request-context";

/**
 * The club's director or deputy adds a unit for the club year (#1690). Only while the club has units switched on; another
 * club, a registrar, a reporter, an Area Coordinator and staff without an act-as get a refusal. Audited.
 */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { actor } = await requireClubUnitsAccess(organizationId);
    const input = clubUnitCreateSchema.parse(await readRosterJson(request));
    const unit = await createClubUnit(organizationId, input, actor);
    return Response.json({ unit }, { status: 201 });
  } catch (error) {
    return clubUnitApiError(error, "Adding a club unit");
  }
}

export const POST = withRequestContext(postHandler);
