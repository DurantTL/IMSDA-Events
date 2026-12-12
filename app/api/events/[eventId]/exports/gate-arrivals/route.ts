import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { withRequestContext } from "@/lib/request-context";
import { gateArrivalsCsv } from "@/modules/checkin-stations/gate-service";
import { staffStationApiError } from "@/modules/checkin-stations/staff-http";
import { findActiveMembership } from "@/modules/events/repository";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { eventFileScope } from "@/modules/reporting/export-scope";

type RouteContext = { params: Promise<{ eventId: string }> };

/** The gate arrival list (#1684) as a CSV for staff who can use check-in: name, club and time only. Every download is audited. */
async function getHandler(_request: Request, context: RouteContext) {
  try {
    const { eventId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "MANAGE_CHECK_IN", findActiveMembership);
    const csv = await gateArrivalsCsv({ eventId, actorUserId: access.user.id });
    return csvDownloadResponse(csv, exportFileName({ scope: await eventFileScope(eventId), kind: "gate-arrivals" }));
  } catch (error) {
    return staffStationApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
