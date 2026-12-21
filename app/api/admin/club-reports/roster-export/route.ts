import { withRequestContext } from "@/lib/request-context";
import { AccessDeniedError } from "@/modules/access/authorization";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { resolveAreaClubYear } from "@/modules/club-reports/area-club-year";
import { rosterApiError, readRosterJson } from "@/modules/club-rosters/api-errors";
import { parseCoordinatorRosterExportBody } from "@/modules/club-rosters/coordinator-export-columns";
import { runCoordinatorRosterExport } from "@/modules/club-rosters/coordinator-export";
import { requireStaffClubExport } from "@/modules/organizations/access";
import { ALL_CLUB_KINDS } from "@/modules/organizations/area-coordinator-ministries-domain";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";

/**
 * POST only, same-origin: a download writes an audit entry, so no link can start it. The roster export for conference
 * staff (#2267): the Area Coordinator's closed column list (no birth dates, contacts, medical or insurance data) over
 * every club. Gate: a system administrator, Clubs Administrator or Youth Admin (403 for anyone else). Every preview and
 * download is audited by the module.
 */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireStaffClubExport();
    const params = parseCoordinatorRosterExportBody(await readRosterJson(request));
    // Sterling Volunteers status is system administrators only (modules/organizations/access.ts), so no other staff role may export it.
    const isSystemAdmin = !actor.viaClubsAdministrator && !actor.viaYouthAdministrator;
    if (!isSystemAdmin && params.columns.includes("sterling")) {
      return Response.json(
        { error: "VALIDATION_ERROR", message: "Sterling Volunteers status is available to system administrators only." },
        { status: 400, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    const clubYear = resolveAreaClubYear(params.year);
    const result = await runCoordinatorRosterExport(
      { columns: params.columns, clubs: params.clubs, clubYear, preview: params.preview, kinds: ALL_CLUB_KINDS },
      actor,
    );
    if ("csv" in result) {
      return csvDownloadResponse(result.csv, exportFileName({ scope: clubYear, kind: "club-rosters" }));
    }
    return Response.json(
      { headers: result.headers, rows: result.rows, totalRows: result.totalRows },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status, headers: { "Cache-Control": "private, no-store" } });
    return rosterApiError(error, "Building a staff roster export");
  }
}

export const POST = withRequestContext(postHandler);
