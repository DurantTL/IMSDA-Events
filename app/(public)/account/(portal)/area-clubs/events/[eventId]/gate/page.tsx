import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AreaGateSwitch } from "@/components/area-gate-switch";
import { AreaGateWorkspace } from "@/components/area-gate-workspace";
import { BackLink } from "@/components/back-link";
import { CoordinatorUnavailable } from "@/components/coordinator-overview";
import { GateArrivalsList } from "@/components/gate-arrivals-list";
import { logError } from "@/lib/logger";
import { gateEventForCoordinator } from "@/modules/checkin-stations/gate-coordinator";
import { isGateModeEnabled, listGateArrivals } from "@/modules/checkin-stations/gate-service";
import { ScopedToggleError, requireAreaCoordinatorToggleActor } from "@/modules/event-modules/scoped-toggle";
import { currentAreaCoordinator, currentAreaCoordinatorViewerActive } from "@/modules/organizations/area-coordinators";

export const metadata: Metadata = { title: "Gate mode", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * Gate mode for one published club event (#1684), for an Area Coordinator: the optional tool that looks up a person at the
 * gate (name, club, registered or not, and Sterling for adults), logs arrivals and lists them with a CSV. The coordinator's one
 * write here is the switch and the arrival log; everything else stays view-only. Staff acting as a coordinator (#442) see a
 * view-only note, and staff use the same tool from Check-in.
 */
export default async function AreaGatePage({ params }: { params: Promise<{ eventId: string }> }) {
  // Layouts do not re-run on navigation, so every page checks for itself (#657).
  if (!(await currentAreaCoordinatorViewerActive())) notFound();
  const { eventId } = await params;
  const account = await currentAreaCoordinator();
  const loaded = account
    ? await (async () => {
      const actor = await requireAreaCoordinatorToggleActor();
      const { eventName } = await gateEventForCoordinator(actor, eventId);
      const [enabled, list] = await Promise.all([isGateModeEnabled(eventId), listGateArrivals(eventId)]);
      return { enabled, list, eventName };
    })().catch((error: unknown) => {
      if (error instanceof ScopedToggleError) return "missing" as const;
      logError("Coordinator gate mode read failed", error, { eventId });
      return null;
    })
    : "view-only" as const;
  if (loaded === "missing") notFound();
  const endpoint = `/api/attendee/area-clubs/events/${encodeURIComponent(eventId)}/gate`;
  return (
    <section className="public-manage-card page-stack coordinator-destination">
      <BackLink href="/account/area-clubs/events">Back to club events</BackLink>
      {loaded === null ? (
        <CoordinatorUnavailable what="Gate mode" />
      ) : loaded === "view-only" ? (
        <>
          <div className="public-manage-card-heading">
            <p className="public-registration-eyebrow">Club coordination</p>
            <h2>Gate mode</h2>
          </div>
          <p className="field-help">Only an Area Coordinator signed in with their own account can use this tool.</p>
        </>
      ) : (
        <>
          <div className="public-manage-card-heading">
            <p className="public-registration-eyebrow">Club coordination</p>
            <h2>Gate mode<br /><span translate="no">{loaded.eventName}</span></h2>
          </div>
          <p className="field-help">
            An optional tool for the person at the gate. Look up a name or scan a pass to see whether someone is registered for this event, which club they are with and, for adults,
            whether Sterling Volunteers is current. It shows nothing else about them. Every lookup is recorded. Turning it on also shows a Gate tab on this event&apos;s check-in stations.
          </p>
          {loaded.enabled ? (
            <>
              <p className="field-help" role="status">Gate mode is on for this event.</p>
              <AreaGateWorkspace endpoint={endpoint} />
              <AreaGateSwitch enabled endpoint={endpoint} />
            </>
          ) : (
            <>
              <p className="field-help" role="status">Gate mode is off for this event.</p>
              <AreaGateSwitch enabled={false} endpoint={endpoint} />
            </>
          )}
          <GateArrivalsList arrivals={loaded.list.arrivals} exportHref={`${endpoint}/arrivals-export`} total={loaded.list.total} />
        </>
      )}
    </section>
  );
}
