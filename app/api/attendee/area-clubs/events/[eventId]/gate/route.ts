import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { gateModeToggleSchema } from "@/modules/checkin-stations/domain";
import { gateActorForCoordinator, gateCoordinatorApiError } from "@/modules/checkin-stations/gate-coordinator";
import { setGateMode } from "@/modules/checkin-stations/gate-service";
import { applyStationPrivateHeaders, readStationBody, stationJson } from "@/modules/checkin-stations/http";
import { requireAreaCoordinatorToggleActor } from "@/modules/event-modules/scoped-toggle";

type RouteContext = { params: Promise<{ eventId: string }> };

/** An Area Coordinator switches Gate mode (#1684) on or off for a published club event. Off hides the tool and keeps the logged arrivals. Audited under the coordinator's account. */
async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return applyStationPrivateHeaders(originError);
  try {
    const actor = await requireAreaCoordinatorToggleActor();
    const { eventId } = await context.params;
    await gateActorForCoordinator(actor, eventId);
    const input = gateModeToggleSchema.parse(await readStationBody(request));
    return stationJson(await setGateMode(eventId, { attendeeAccountId: actor.accountId }, input.enabled));
  } catch (error) {
    return gateCoordinatorApiError(error);
  }
}

export const PUT = withRequestContext(putHandler);
