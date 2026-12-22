import { AccessDeniedError, effectivePermissions, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { findActiveMembership } from "@/modules/events/repository";
import { locationParam, resolveLocationFilter } from "@/modules/event-locations/filter";
import { orderQuantityRows, publishedFormDefinitions } from "@/modules/registrations/order-quantities-export";
import { listRegistrations } from "@/modules/registrations/repository";
import { toCsv } from "@/modules/reporting/csv";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { eventFileScope } from "@/modules/reporting/export-scope";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

async function getHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  try {
    const { eventId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "VIEW_REPORTS", findActiveMembership);
    const permissions = new Set(effectivePermissions(access.user, access.membership));
    const { locationId } = await resolveLocationFilter(eventId, locationParam(request));
    const registrations = await listRegistrations(eventId, { statuses: ["SUBMITTED", "CONFIRMED", "WAITLISTED"], locationId });
    // Phone numbers and mailing addresses only for staff who may see personal details.
    const rows = orderQuantityRows(registrations, await publishedFormDefinitions(eventId), { includeContactDetails: permissions.has("VIEW_SENSITIVE_DATA") });
    return csvDownloadResponse(toCsv(rows), exportFileName({ scope: await eventFileScope(eventId), kind: "order-quantities" }));
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      return Response.json({ error: error.code, message: error.message }, { status: error.status });
    }
    logError("Unable to export order quantities", error);
    return Response.json({ error: "ORDER_QUANTITIES_EXPORT_FAILED" }, { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);
