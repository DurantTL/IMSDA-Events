import "server-only";

import { AccessDeniedError } from "@/modules/access/authorization";
import { loadScopedToolEvent, ScopedToggleError } from "@/modules/event-modules/scoped-toggle";
import { isAreaCoordinator } from "@/modules/organizations/area-coordinators";
import { areaCoordinatorGateActor, type GateActor } from "@/modules/checkin-stations/gate-service";
import { stationApiError, stationJson } from "@/modules/checkin-stations/http";
import { StationServiceError } from "@/modules/checkin-stations/service";

/**
 * Gate mode (#1684) for an Area Coordinator, from the coordinator portal. It is one narrow ability: switch the optional gate tool
 * on or off for a published club event, use the lookup and log arrivals there, and download the arrival list. Everything else a
 * coordinator can do stays view-only. The caller has already passed `requireAreaCoordinatorToggleActor` (an active grant, the
 * second sign-in step passed, the coordinator's own account: staff acting as a coordinator are refused, #1788); this
 * re-reads the grant and the event so a service stays safe when called from anywhere else.
 */
export async function gateEventForCoordinator(actor: { accountId: string }, eventId: string): Promise<{ gate: GateActor; eventName: string }> {
  if (!(await isAreaCoordinator(actor.accountId))) throw new ScopedToggleError("NOT_AVAILABLE", "That could not be found.");
  const event = await loadScopedToolEvent(eventId, "area-coordinator", "That could not be found.");
  return { gate: areaCoordinatorGateActor(eventId, actor.accountId), eventName: event.name };
}

export async function gateActorForCoordinator(actor: { accountId: string }, eventId: string): Promise<GateActor> {
  return (await gateEventForCoordinator(actor, eventId)).gate;
}

export const GATE_MODE_OFF_COORDINATOR_MESSAGE = "Gate mode is off. Switch it on above to use it.";

/** The same answers as the station routes, and a refusal that tells a non-coordinator nothing. */
export function gateCoordinatorApiError(error: unknown) {
  if (error instanceof ScopedToggleError) return stationJson({ error: error.code, message: error.message }, { status: 404 });
  if (error instanceof AccessDeniedError) return stationJson({ error: error.code, message: error.message }, { status: error.status });
  // The station's wording points at the Gate tab; the coordinator's switch is on the same page.
  if (error instanceof StationServiceError && error.code === "GATE_MODE_OFF") {
    return stationJson({ error: error.code, message: GATE_MODE_OFF_COORDINATOR_MESSAGE }, { status: 403 });
  }
  return stationApiError(error);
}
