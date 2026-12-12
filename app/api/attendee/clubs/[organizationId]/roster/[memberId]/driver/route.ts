import { z } from "zod";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { actorAttribution, requireRosterAccess } from "@/modules/club-rosters/access";
import { readRosterJson, rosterApiError } from "@/modules/club-rosters/api-errors";
import { rosterSchoolDetailsVisible } from "@/modules/club-rosters/school-details-access";
import { listRoster, setApprovedDriver } from "@/modules/club-rosters/repository";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; memberId: string }> };

const driverSchema = z.object({ approved: z.boolean() }).strict();

/**
 * The club's director or deputy marks an adult or staff member as an approved driver, or takes the mark off (#1695).
 * Leaders only (the same `manageTeam` capability that manages the club's team): a registrar, another club's director,
 * an Area Coordinator and conference staff all get an error. Audited.
 */
async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, memberId } = await context.params;
    const access = await requireRosterAccess(organizationId, new Date(), "manageTeam");
    const input = driverSchema.parse(await readRosterJson(request));
    const result = await setApprovedDriver(organizationId, memberId, input.approved, actorAttribution(access.actor));
    const clubYear = clubYearFor(new Date());
    const members = await listRoster(organizationId, clubYear, new Date(), { includeSchoolDetails: rosterSchoolDetailsVisible(access) });
    return Response.json({ memberId, ...result, clubYear, members }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return rosterApiError(error, "Marking an approved driver");
  }
}

export const PUT = withRequestContext(putHandler);
