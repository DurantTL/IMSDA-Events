import { withRequestContext } from "@/lib/request-context";
import { campStoreApiError, requireCampStoreAccess } from "@/modules/camp-store/api";
import { stockCsv } from "@/modules/camp-store/domain";
import { listItems } from "@/modules/camp-store/repository";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";

/** The current stock as CSV, every item including archived ones. */
async function getHandler(_request: Request, context: { params: Promise<{ eventId: string }> }) {
  try {
    const { eventId } = await context.params;
    await requireCampStoreAccess(eventId);
    return csvDownloadResponse(stockCsv(await listItems(eventId)), exportFileName({ scope: eventId, kind: "camp-store-stock" }));
  } catch (error) { return campStoreApiError(error); }
}

export const GET = withRequestContext(getHandler);
