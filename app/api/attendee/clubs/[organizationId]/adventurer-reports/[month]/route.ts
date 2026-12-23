import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { adventurerReportApiError } from "@/modules/adventurer-reports/api-errors";
import { saveAdventurerReport } from "@/modules/adventurer-reports/repository";
import { adventurerReportInputSchema } from "@/modules/adventurer-reports/schemas";
import { actorAttribution, requireClubCapability } from "@/modules/club-rosters/access";
import { withRequestContext } from "@/lib/request-context";

/** A director, deputy, or reporter saves or submits an Adventurer club's monthly report. */
async function putHandler(request: Request, context: { params: Promise<{ organizationId: string; month: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, month } = await context.params;
    const access = await requireClubCapability(organizationId, "submitReports");
    const input = adventurerReportInputSchema.parse(await request.json());
    return Response.json({ report: await saveAdventurerReport(organizationId, month, input, actorAttribution(access.actor)) });
  } catch (error) {
    return adventurerReportApiError(error, "Saving the Adventurer report");
  }
}

export const PUT = withRequestContext(putHandler);
