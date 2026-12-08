import { constituencyApiError } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { checkedInCsvRows } from "@/modules/constituency-session/checkin-domain";
import { auditCheckedInExport, listSeats } from "@/modules/constituency-session/checkin-repository";
import { delegateTypeLabels } from "@/modules/constituency-session/shared";
import { toCsv } from "@/modules/reporting/csv";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string }> };

/**
 * The checked-in delegates as a CSV (#2047, slice 2): name, church, area, type, attendance, clicker number and time. System
 * administrator only, module on, checked on every request. Cells go through the formula-safe `toCsv`. Each download is audited
 * with a row count before the file is sent.
 */
async function getHandler(_request: Request, context: Context) {
  try {
    const { eventId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    const rows = checkedInCsvRows(await listSeats(eventId), delegateTypeLabels);
    await auditCheckedInExport(eventId, actor.id, rows.length - 1);
    return csvDownloadResponse(toCsv(rows), exportFileName({ scope: eventId, kind: "constituency-checked-in" }));
  } catch (error) {
    return constituencyApiError(error, "Exporting the checked-in delegates");
  }
}

export const GET = withRequestContext(getHandler);
