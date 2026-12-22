import { withRequestContext } from "@/lib/request-context";
import { exportExhibitorLeads } from "@/modules/exhibitor-leads/account-repository";
import { exhibitorApiError } from "@/modules/exhibitor-leads/api-errors";
import { requireExhibitorAccount } from "@/modules/exhibitor-leads/attendee-route";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";

/** An exhibitor contact downloads their own leads (#87). Audited; withdrawn shares are left out. */
async function getHandler(request: Request) {
  try {
    const gate = await requireExhibitorAccount(request, "export");
    if (!gate.account) return gate.response;
    const csv = await exportExhibitorLeads(gate.account);
    return csvDownloadResponse(csv, exportFileName({ scope: "booth", kind: "leads" }));
  } catch (error) { return exhibitorApiError(error); }
}

export const GET = withRequestContext(getHandler);
