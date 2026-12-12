import { AccessDeniedError } from "@/modules/access/authorization";
import { requireConferenceApprover } from "@/modules/master-guide/access";
import { filterInvestiture, investitureCsvRows, parseInvestitureFilters, parseInvestitureSort, sortInvestiture } from "@/modules/master-guide/investiture-domain";
import { auditInvestitureExport, listInvestitureRows } from "@/modules/master-guide/repository";
import { toCsv } from "@/modules/reporting/csv";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

/**
 * The Master Guide investiture list as a CSV file (#1698): the same rows, filters and order as the page, for a system
 * administrator or an active Clubs Administrator only (checked here on every request). Each export is audited with who, the
 * filters and the row count, never the rows. The columns are the page's: no birth date, health, insurance or guardian detail.
 */
async function getHandler(request: Request) {
  try {
    const actor = await requireConferenceApprover();
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const filters = parseInvestitureFilters(params);
    const now = new Date();
    const selected = sortInvestiture(filterInvestiture(await listInvestitureRows(), filters), parseInvestitureSort(params));
    // Recorded before the file is sent, so an export that was handed over always has its entry.
    await auditInvestitureExport({ actor, filters, rowCount: selected.length });
    return csvDownloadResponse(toCsv(investitureCsvRows(selected)), exportFileName({ scope: filters.clubYear ?? "all-years", kind: "master-guide-investiture", date: now }));
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      return Response.json({ error: error.code, message: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
    }
    logError("Exporting the Master Guide investiture list failed", error);
    return Response.json({ error: "MASTER_GUIDE_EXPORT_FAILED", message: "The export could not be completed." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export const GET = withRequestContext(getHandler);
