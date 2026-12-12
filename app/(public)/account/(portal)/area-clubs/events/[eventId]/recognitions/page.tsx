import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { CoordinatorUnavailable } from "@/components/coordinator-overview";
import { RecognitionsSwitch } from "@/components/recognitions-switch";
import { RecognitionsWorkspace } from "@/components/recognitions-workspace";
import { logError } from "@/lib/logger";
import { loadScopedToolEvent, ScopedToggleError, scopedModuleIsOn } from "@/modules/event-modules/scoped-toggle";
import { currentAreaCoordinator, currentAreaCoordinatorViewerActive } from "@/modules/organizations/area-coordinators";
import { RECOGNITION_MODULE_KEY } from "@/modules/recognitions/domain";
import { loadRecognitionSummary, requireRecognitionsOn } from "@/modules/recognitions/repository";
import { requireAreaCoordinatorRecognitionActor } from "@/modules/recognitions/settings";

export const metadata: Metadata = { title: "Recognitions", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * Recognitions for one published club event (#1683), for an Area Coordinator: switch it on for their own use, list the pins, patches
 * and stars, and mark who earned one by name or by scanning their pass. Only the clubs of the ministries on their grant are listed.
 * Staff acting as a coordinator (#442) see a view-only note: marking needs the coordinator's own signed-in account.
 */
export default async function AreaRecognitionsPage({ params }: { params: Promise<{ eventId: string }> }) {
  // Layouts do not re-run on navigation, so every page checks for itself (#657).
  if (!(await currentAreaCoordinatorViewerActive())) notFound();
  const { eventId } = await params;
  const account = await currentAreaCoordinator();
  const loaded = account
    ? await (async () => {
      const actor = await requireAreaCoordinatorRecognitionActor();
      const event = await loadScopedToolEvent(eventId, "area-coordinator", "That club event could not be found.");
      const enabled = await scopedModuleIsOn(eventId, RECOGNITION_MODULE_KEY);
      if (!enabled) return { eventName: event.name, enabled: false as const };
      await requireRecognitionsOn(eventId, actor);
      return { eventName: event.name, enabled: true as const, initial: await loadRecognitionSummary(eventId, actor) };
    })().catch((error: unknown) => {
      if (error instanceof ScopedToggleError) return "missing" as const;
      logError("Coordinator recognitions read failed", error, { eventId });
      return null;
    })
    : "view-only" as const;
  if (loaded === "missing") notFound();
  const base = `/api/attendee/area-clubs/events/${encodeURIComponent(eventId)}/recognitions`;
  return (
    <section className="public-manage-card page-stack coordinator-destination">
      <BackLink href="/account/area-clubs/events">Back to club events</BackLink>
      {loaded === null ? (
        <CoordinatorUnavailable what="Recognitions" />
      ) : loaded === "view-only" ? (
        <>
          <div className="public-manage-card-heading">
            <p className="public-registration-eyebrow">Club coordination</p>
            <h2>Recognitions</h2>
          </div>
          <p className="field-help">Only an Area Coordinator signed in with their own account can use this tool.</p>
        </>
      ) : (
        <>
          <div className="public-manage-card-heading">
            <p className="public-registration-eyebrow">Club coordination</p>
            <h2>Recognitions</h2>
            <p translate="no">{loaded.eventName}</p>
          </div>
          <p className="field-help">
            An optional tool for pins, patches and stars given at a club event, such as memory verse pins and Bible-reading patches. Turning it on changes nothing for clubs. You
            mark who earned one by name or by scanning their pass, and you see the totals and a hand-out list for the clubs you coordinate. Turning it off hides it and keeps everything already marked.
          </p>
          {loaded.enabled ? (
            <>
              <p className="field-help" role="status">Recognitions are on for this event.</p>
              <RecognitionsWorkspace canDefine canEditDefinitions={false} endpointBase={base} eventId={eventId} initial={loaded.initial} />
              <RecognitionsSwitch enabled endpoint={`${base}/settings`} eventId={eventId} />
            </>
          ) : (
            <>
              <p className="field-help" role="status">Recognitions are off for this event, so nothing can be marked.</p>
              <RecognitionsSwitch enabled={false} endpoint={`${base}/settings`} eventId={eventId} />
            </>
          )}
        </>
      )}
    </section>
  );
}
