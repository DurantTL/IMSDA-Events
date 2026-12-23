import type { Metadata } from "next";
import { AdminHub } from "@/components/admin-hub";
import Link from "next/link";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { EventActivityPanel } from "@/components/event-activity-panel";
import { EventModuleToggle } from "@/components/event-module-toggle";
import {
  applicabilityLabels,
  buildEventModulesView,
  buildRequestPanel,
  healthStripState,
} from "@/components/event-modules-page-model";
import { buildEventSetupView, eventSetupEmptyCopy } from "@/components/event-setup-model";
import { buildMoreDirectoryCards, staffPageTitles } from "@/components/staff-navigation";
import { resolveStaffViewer } from "@/modules/club-forms/access";
import { listRecentAuditActivity } from "@/modules/audit/audit-service";
import { eventModuleDefinition, type EventModuleKey } from "@/modules/event-modules/catalog";
import { moduleState } from "@/modules/event-modules/service";
import { listModuleRequestsForEvent } from "@/modules/event-modules/requests";
import { formatRequestDate, latestRequestPerModule } from "@/modules/event-modules/request-domain";
import { ModuleRequestForm } from "@/components/module-request-form";
import { AccessRestricted } from "@/components/access-restricted";
import { resolveEventContext } from "@/modules/events/selection";
import { eventKindFromAudience, selectActivity } from "@/modules/events/settings-sections";
import { resolveClubOversight } from "@/modules/club-rosters/event-oversight";
import { canAccessOperationalHealth, operationalHealthAccessFor } from "@/modules/operations/access";
import { getOperationalHealth } from "@/modules/operations/repository";
import { eventHasTrainingTracks } from "@/modules/honors/instructor-tracks";
import { loadBranding } from "@/modules/system-admin/branding";
import { WALLET_MODULE_KEY } from "@/modules/wallet/domain";
import { readyWalletProviders } from "@/modules/wallet/settings";

/**
 * `/more` is the Event setup page (#1586, #741): everything the event is set up with as grouped cards, each opening its own
 * page, then the module controls that have no page of their own (health strip, change-of-type leftovers, modules that are
 * off, the request form and the activity trail). The page title is "Event setup", once as the shell's H1 and once as the
 * hidden duplicate H2 every staff page carries. Each module's on/off switch lives on Event features, a card here.
 */
export const metadata: Metadata = { title: staffPageTitles.eventSetup };

export default async function MorePage({ searchParams }: { searchParams: Promise<{ event?: string; activity?: string }> }) {
  const { productName } = await loadBranding();
  const { event: requested, activity: activityFilter } = await searchParams;
  const { event, permissions, user } = await resolveEventContext(requested);
  // Event data needs the event view permission; kitchen staff (#1029) hold only the kitchen counts permission.
  if (!permissions.includes("VIEW_EVENT")) {
    return <AccessRestricted title="More is restricted" detail="Your event role does not include this page." whoToAsk="your event administrator" />;
  }
  const { allowed: clubOversight, clubEvent } = await resolveClubOversight(event.id);
  const isSystemAdmin = user.globalRole === "SYSTEM_ADMIN";
  const kind = eventKindFromAudience(clubEvent ? "CLUB" : "GENERAL");
  // Activity is filtered to the event type (#624); "?activity=all" shows every entry.
  const showAllActivity = activityFilter === "all";
  const allActivity = permissions.includes("VIEW_REPORTS") ? await listRecentAuditActivity(event.id, 40) : [];
  const activity = selectActivity(allActivity, kind, showAllActivity);
  const eventQuery = `?event=${event.id}`;

  // Every card with its permission result and no module hiding, from the same
  // source the launcher and the desktop sidebar read (see
  // `tests/mobile-directory-parity.test.ts`). The page view then applies the
  // module rules: enabled modules for anyone who may open them, disabled ones
  // for a system administrator only. A module being on never grants access.
  const cards = buildMoreDirectoryCards({
    permissions,
    clubOversight,
    clubEvent,
    isSystemAdmin,
    clubFormsAccess: Boolean(await resolveStaffViewer()),
    eventQuery,
  });
  // Rows plus the data a module works on, the same state the launcher reads, so the two agree.
  const state = await moduleState(event.id);
  const view = buildEventModulesView({ cards, stored: state.stored, effective: state.effective, dataPresent: state.dataPresent, dataForced: state.dataForced, isSystemAdmin, audience: clubEvent ? "CLUB" : "GENERAL" });

  // Event Admins (never system administrators, who turn modules on directly) can ask for a module that is off.
  const canRequest = !isSystemAdmin && permissions.includes("CONFIGURE_EVENT");
  const requests = canRequest ? await listModuleRequestsForEvent(event.id) : [];
  const requestPanel = buildRequestPanel({
    effective: state.effective,
    dataPresent: state.dataPresent,
    audience: clubEvent ? "CLUB" : "GENERAL",
    requests,
    canRequest,
    // Wallet passes (#267) stay out of sight until a provider account has been added.
    notSetUp: new Set<EventModuleKey>(canRequest && (await readyWalletProviders()).length === 0 ? [WALLET_MODULE_KEY] : []),
  });
  const approved = [...latestRequestPerModule(requests).values()].filter((request) => request.status === "APPROVED" && state.effective.has(request.moduleKey as EventModuleKey));

  // The health strip reuses the Operational health data for staff who may open it; nobody else gets a strip.
  const health = canAccessOperationalHealth(permissions)
    ? healthStripState((await getOperationalHealth(event.id, operationalHealthAccessFor(permissions))).summary)
    : null;

  // Training tracks (Leadership Weekend): an event without the Honors module has no other way to its teachers. It
  // stays while anyone holds a track, even after the form is taken down. A failed read only leaves the link out.
  const hasTracks = permissions.includes("CONFIGURE_EVENT") && await eventHasTrainingTracks(event.id).catch(() => false);

  const setup = buildEventSetupView({ eventName: event.name, eventQuery, permissions, view });
  const featuresShown = setup.groups.some((group) => group.cards.some((card) => card.href.startsWith("/more/features")));

  return (
    <section className="page-stack event-modules-page">
      <AdminHub view={setup} />
      {setup.groups.length === 0 && <p className="quiet-copy">{eventSetupEmptyCopy}</p>}
      {!view.canToggle && setup.groups.length > 0 && <p className="quiet-copy">Only a system administrator turns modules on or off.{featuresShown ? " Event features shows what this event uses." : ""}</p>}

      {hasTracks && (
        <section className="panel" aria-labelledby="track-teachers-heading">
          <h2 id="track-teachers-heading">Training track teachers</h2>
          <p className="quiet-copy">Invite teachers and give them their training tracks. Each sees the names and clubs of the people in their tracks.</p>
          <p><Link className="secondary-button" href={`/more/honors/instructors${eventQuery}`}>Choose teachers</Link></p>
        </section>
      )}

      {health && (
        <section className="event-modules-health" data-state={health.state} aria-label="Event health">
          {health.state === "clear" ? <CheckCircle2 aria-hidden="true" size={20} /> : <AlertTriangle aria-hidden="true" size={20} />}
          <p role="status">{health.message}</p>
          <Link className="secondary-button" href={`/more/health${eventQuery}`}>Operational health</Link>
        </section>
      )}

      {view.leftOver.length > 0 && (
        <section className="panel event-modules-leftover" aria-label="Left over from a change of event type">
          <h2>Left over from a change of event type</h2>
          <p className="quiet-copy">These are turned on but do not apply to this kind of event. Turning them off keeps their data.</p>
          <div className="foundation-grid">
            {view.leftOver.map((definition) => (
              <article className="panel foundation-card event-module-card" data-module={definition.key} key={definition.key}>
                <h3>{definition.title}</h3>
                <p>{definition.description}</p>
                <EventModuleToggle enabled eventId={event.id} moduleKey={definition.key} title={definition.title} />
              </article>
            ))}
          </div>
        </section>
      )}

      {view.disabled.length > 0 && (
        <details className="panel activity-disclosure event-modules-off" id="not-used-by-this-event">
          <summary><h2>Not used by this event</h2><small>{view.disabled.length} off. Turning one on keeps nothing hidden; turning one off never deletes data.</small></summary>
          <div className="foundation-grid">
            {view.disabled.map(({ definition, canEnable }) => (
              <article className="panel foundation-card event-module-card" data-module={definition.key} key={definition.key}>
                <h3>{definition.title}</h3>
                <p>{definition.description}</p>
                <small>{applicabilityLabels[definition.appliesTo]}</small>
                {canEnable
                  ? <EventModuleToggle enabled={false} eventId={event.id} moduleKey={definition.key} title={definition.title} />
                  : <p className="quiet-copy event-module-reason">Does not apply to this event.</p>}
              </article>
            ))}
          </div>
        </details>
      )}

      {canRequest && (
        <section className="panel module-requests" id="request-a-feature" aria-labelledby="request-a-feature-heading">
          <h2 id="request-a-feature-heading" tabIndex={-1}>Request a feature</h2>
          <p className="quiet-copy">Ask the conference office to turn on a feature this event does not use yet. A system administrator reviews every request.</p>
          {approved.length > 0 && (
            <ul className="module-request-status" aria-label="Approved requests">
              {approved.map((request) => (
                <li data-status="APPROVED" key={request.moduleKey}>
                  {eventModuleDefinition(request.moduleKey as EventModuleKey).title}: approved{request.decidedAt ? ` ${formatRequestDate(request.decidedAt)}` : ""}. It is on now.
                </li>
              ))}
            </ul>
          )}
          {requestPanel.length === 0 && <p className="quiet-copy">Every feature that applies to this event is already on.</p>}
          <div className="foundation-grid">
            {requestPanel.map(({ definition, latest, canRequest: mayAsk }) => (
              <article className="panel foundation-card event-module-card" data-request-module={definition.key} key={definition.key}>
                <h3>{definition.title}</h3>
                <p>{definition.description}</p>
                {latest?.status === "PENDING" && (
                  <p className="module-request-state" data-status="PENDING" role="status">Requested {formatRequestDate(latest.createdAt)}. Waiting for a system administrator.</p>
                )}
                {latest?.status === "DECLINED" && (
                  <p className="module-request-state" data-status="DECLINED">Declined{latest.decidedAt ? ` ${formatRequestDate(latest.decidedAt)}` : ""}: {latest.declineReason ?? "No reason was given."} You can ask again.</p>
                )}
                {mayAsk && <ModuleRequestForm eventId={event.id} moduleKey={definition.key} title={definition.title} />}
              </article>
            ))}
          </div>
        </section>
      )}

      {permissions.includes("VIEW_REPORTS") && <EventActivityPanel eventId={event.id} kind={kind} selection={activity} showAll={showAllActivity} />}
      {process.env.NODE_ENV !== "production" && <section className="panel review-gate"><div><p className="eyebrow">Testing status</p><h2>This local workspace uses test data</h2><p>Changes stay in the local {productName} database. Live card charging and external delivery remain off until their configured test connections are ready.</p></div><span className="review-badge">Local testing</span></section>}
    </section>
  );
}
