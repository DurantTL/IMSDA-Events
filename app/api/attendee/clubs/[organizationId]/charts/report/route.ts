import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { actorAttribution, requireRosterAccess } from "@/modules/club-rosters/access";
import { readRosterJson, rosterApiError } from "@/modules/club-rosters/api-errors";
import { RosterReportError, runRosterReport } from "@/modules/club-roster-charts/repository";
import { rosterReportRequestSchema } from "@/modules/club-roster-charts/report-columns";
import { withRequestContext } from "@/lib/request-context";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";

/**
 * Downloads the club roster report (#1704) as a CSV in the chosen columns. POST, never a cacheable read: every download
 * is audited. Only the club's director and deputy, only while the club has Roster charts switched on; anyone else gets
 * the same refusal as a club without the feature. No health, contact or full birth date column exists to choose.
 */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const access = await requireRosterAccess(organizationId);
    const input = rosterReportRequestSchema.parse(await readRosterJson(request));
    const result = await runRosterReport(organizationId, access.capabilities, input.columns, actorAttribution(access.actor));
    return csvDownloadResponse(result.csv, exportFileName({ scope: organizationId, kind: "roster-report" }));
  } catch (error) {
    if (error instanceof RosterReportError) {
      return Response.json({ error: error.code, message: error.message }, { status: error.code === "NOT_AVAILABLE" ? 404 : 503 });
    }
    return rosterApiError(error, "Building the roster report");
  }
}

export const POST = withRequestContext(postHandler);
