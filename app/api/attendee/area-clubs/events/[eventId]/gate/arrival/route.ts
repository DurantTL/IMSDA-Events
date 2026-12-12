import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { gateArrivalSchema } from "@/modules/checkin-stations/domain";
import { gateActorForCoordinator, gateCoordinatorApiError } from "@/modules/checkin-stations/gate-coordinator";
import { recordGateArrival } from "@/modules/checkin-stations/gate-service";
import { applyStationPrivateHeaders, readStationBody, stationJson } from "@/modules/checkin-stations/http";
import { requireAreaCoordinatorToggleActor } from "@/modules/event-modules/scoped-toggle";

type RouteContext = { params: Promise<{ eventId: string }> };

/** Gate mode (#1684) for an Area Coordinator: note "arrived at gate" for one person. Never a check-in. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return applyStationPrivateHeaders(originError);
  try {
    const actor = await requireAreaCoordinatorToggleActor();
    const { eventId } = await context.params;
    const gate = await gateActorForCoordinator(actor, eventId);
    const input = gateArrivalSchema.parse(await readStationBody(request));
    return stationJson(await recordGateArrival(gate, input));
  } catch (error) {
    return gateCoordinatorApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
