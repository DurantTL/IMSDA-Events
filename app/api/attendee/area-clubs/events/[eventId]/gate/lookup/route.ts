import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { STATION_LOOKUP_LIMIT_PER_MINUTE, gateLookupSchema } from "@/modules/checkin-stations/domain";
import { gateActorForCoordinator, gateCoordinatorApiError } from "@/modules/checkin-stations/gate-coordinator";
import { gateLookup } from "@/modules/checkin-stations/gate-service";
import { applyStationPrivateHeaders, readStationBody, stationJson } from "@/modules/checkin-stations/http";
import { requireAreaCoordinatorToggleActor } from "@/modules/event-modules/scoped-toggle";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkCheckInStationLookupRateLimit } from "@/modules/rate-limit/service";

type RouteContext = { params: Promise<{ eventId: string }> };

/** Gate lookup (#1684) for an Area Coordinator: a typed name or a scanned pass. Name, club, registered or not and adult Sterling only; refused while gate mode is off; every lookup is audited. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return applyStationPrivateHeaders(originError);
  try {
    const actor = await requireAreaCoordinatorToggleActor();
    const { eventId } = await context.params;
    const gate = await gateActorForCoordinator(actor, eventId);
    const limit = await checkCheckInStationLookupRateLimit(`area-coordinator:${actor.accountId}`, STATION_LOOKUP_LIMIT_PER_MINUTE);
    if (!limit.allowed) {
      return applyRateLimitHeaders(stationJson({ error: "RATE_LIMITED", message: "Too many lookups. Wait a moment and try again." }, { status: 429 }), limit);
    }
    const input = gateLookupSchema.parse(await readStationBody(request));
    return applyRateLimitHeaders(stationJson(await gateLookup(gate, input)), limit);
  } catch (error) {
    return gateCoordinatorApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
