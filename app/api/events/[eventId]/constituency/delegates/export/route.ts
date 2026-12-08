import { constituencyApiError } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { delegateCsvRows, filterDelegates, parseDelegateFilters, parseDelegateSort, sortDelegates } from "@/modules/constituency-session/domain";
import { auditDelegateExport, listDelegates } from "@/modules/constituency-session/repository";
import { toCsv } from "@/modules/reporting/csv";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string }> };

/**
 * The delegate list as a CSV (#2047): the page's rows, filters and order, in the columns the import reads. System administrator
 * only, module on, checked on every request. Cells go through the formula-safe `toCsv`. Each download is audited with a row count.
 */
async function getHandler(request: Request, context: Context) {
  try {
    const { eventId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const selected = sortDelegates(filterDelegates(await listDelegates(eventId), parseDelegateFilters(params)), parseDelegateSort(params));
    // Recorded before the file is sent, so a download that was handed over always has its entry.
    await auditDelegateExport(eventId, actor.id, selected.length);
    return csvDownloadResponse(toCsv(delegateCsvRows(selected)), exportFileName({ scope: eventId, kind: "constituency-delegates" }));
  } catch (error) {
    return constituencyApiError(error, "Exporting the delegates");
  }
}

export const GET = withRequestContext(getHandler);
