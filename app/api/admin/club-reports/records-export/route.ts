import { ZodError } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { AccessDeniedError } from "@/modules/access/authorization";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { resolveAreaClubYear } from "@/modules/club-reports/area-club-year";
import { runRecordsExport } from "@/modules/club-reports/records-export";
import { parseRecordsExportBody } from "@/modules/club-reports/records-export-columns";
import { rosterApiError, readRosterJson } from "@/modules/club-rosters/api-errors";
import { requireStaffClubExport } from "@/modules/organizations/access";
import { ALL_CLUB_KINDS } from "@/modules/organizations/area-coordinator-ministries-domain";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";

/**
 * POST only, same-origin: a download writes an audit entry, so no link can start it. The Monthly Records export for
 * conference staff (#2267): the Area Coordinator's builder and closed column list over every club. Gate: a system
 * administrator, Clubs Administrator or Youth Admin (403 for anyone else). A preview is at most five rows and is not
 * audited; every download is.
 */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireStaffClubExport();
    const params = parseRecordsExportBody(await readRosterJson(request));
    const clubYear = resolveAreaClubYear(params.year);
    const result = await runRecordsExport(
      { columns: params.columns, layout: params.layout, clubs: params.clubs, clubYear, months: params.months, preview: params.preview, kinds: ALL_CLUB_KINDS },
      actor,
    );
    if (result.csv !== null) {
      return csvDownloadResponse(result.csv, exportFileName({ scope: clubYear, kind: "club-monthly-records" }));
    }
    return Response.json(
      { headers: result.headers, rows: result.rows, totalRows: result.totalRows },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status, headers: { "Cache-Control": "private, no-store" } });
    if (error instanceof ZodError) {
      return Response.json({ error: "INVALID_RECORDS_EXPORT_REQUEST", message: error.issues[0]?.message, issues: error.issues }, { status: 400 });
    }
    return rosterApiError(error, "Building a staff Monthly Records export");
  }
}

export const POST = withRequestContext(postHandler);
