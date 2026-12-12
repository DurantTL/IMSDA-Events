import { withRequestContext } from "@/lib/request-context";
import { gateActorForCoordinator, gateCoordinatorApiError } from "@/modules/checkin-stations/gate-coordinator";
import { gateArrivalsCsv } from "@/modules/checkin-stations/gate-service";
import { requireAreaCoordinatorToggleActor } from "@/modules/event-modules/scoped-toggle";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { eventFileScope } from "@/modules/reporting/export-scope";

type RouteContext = { params: Promise<{ eventId: string }> };

/** The gate arrival list (#1684) as a CSV for an Area Coordinator: name, club and time only. Every download is audited. A coordinator's own account only. */
async function getHandler(_request: Request, context: RouteContext) {
  try {
    const actor = await requireAreaCoordinatorToggleActor();
    const { eventId } = await context.params;
    const gate = await gateActorForCoordinator(actor, eventId);
    const csv = await gateArrivalsCsv(gate);
    return csvDownloadResponse(csv, exportFileName({ scope: await eventFileScope(eventId), kind: "gate-arrivals" }));
  } catch (error) {
    return gateCoordinatorApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
