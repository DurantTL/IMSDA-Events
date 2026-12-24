import { Suspense } from "react";
import { loadBranding } from "@/modules/system-admin/branding";
import { ActAsBanner } from "@/components/act-as-banner";
import { AppShell } from "@/components/app-shell";
import { removableModuleKeys } from "@/components/event-modules-page-model";
import { listActiveEventPermissionsForUser, listActiveEventRolesForUser } from "@/modules/access/membership-repository";
import { isActiveYouthAdministrator, resolveAdminRoleView } from "@/modules/access/admin-roles";
import { isUnionOnlyClubsAdministrator } from "@/modules/access/club-event-access";
import { hasActiveUnionAdministratorGrant } from "@/modules/access/union-copy";
import type { AdminRoleCounts } from "@/modules/access/admin-roles-domain";
import { eventPermissions } from "@/modules/access/permissions";
import { findSwitchableAttendeeAccountForStaff } from "@/modules/attendee-accounts/current-attendee";
import { disabledModuleCardKeys } from "@/modules/event-modules/catalog";
import { moduleStatesByEvent } from "@/modules/event-modules/service";
import { eventsWithOpenReports } from "@/modules/networking/staff-repository";
import { staffClubFormsAccess } from "@/modules/club-forms/access";
import { countWaitingNewClubApplications } from "@/modules/club-applications/repository";
import { eventsNeedingModuleState } from "@/modules/event-modules/shell-scope";
import { countEventsAdminWaiting } from "@/modules/events/events-admin-home-repository";
import { loadWorkspaceEventContext } from "@/modules/events/selection";
import { getAdminAttentionSummary } from "@/modules/system-admin/attention-repository";
import { attentionTotalIsComplete } from "@/modules/system-admin/attention-model";
import { currentStaffActingContext } from "@/modules/organizations/staff-act-as";
import { healthRecordsEnabled } from "@/modules/health-records/flag";
import { getProfilePhotoState, photoUrlFor } from "@/modules/profile-photos/repository";
import { canManageSiteContent } from "@/modules/access/site-content-editor";

/**
 * The staff workspace chrome (sidebar, header, act-as banner), shared by the
 * `(workspace)` layout, which also hosts `/profile` (#646). The layout
 * passes `anyStaffWithoutEvents` for `/profile` so staff with no events still reach their profile
 * instead of being sent to /no-access.
 */
export async function WorkspaceShell({ anyStaffWithoutEvents = false, children }: { anyStaffWithoutEvents?: boolean; children: React.ReactNode }) {
  // Never redirects for event selection (#465): pages resolve their own
  // `?event=`; the layout only needs the default so the shell agrees with them.
  const { autoSelected, defaultEventId, events, user } = await loadWorkspaceEventContext({ anyStaffWithoutEvents });
  const isSystemAdmin = user.globalRole === "SYSTEM_ADMIN";
  const permissionsByEvent = isSystemAdmin
    ? new Map(events.map((event) => [event.id, [...eventPermissions]]))
    : await listActiveEventPermissionsForUser(user.id, events.map((event) => event.id));
  // Club oversight (#387, #428, #481): the same rule as resolveClubOversight —
  // an explicit CLUB-audience event, for its system admins or EVENT_ADMINs.
  // Audience, not billing mode, so an attendee-paid CLUB event still shows
  // club features, and a GENERAL event never does — even for a system admin.
  const rolesByEvent = isSystemAdmin ? new Map() : await listActiveEventRolesForUser(user.id, events.map((event) => event.id));
  // Which More cards are off per event (#741): rows plus the data a module works
  // on, in a fixed number of queries, for events that have not ended, ended within
  // 60 days, or are the default event (see `eventsNeedingModuleState`). For any
  // other event `hiddenCardKeys` is left out and the launcher lists the universal
  // tools only, with the link to the Event modules page for the rest.
  const modulesByEvent = await moduleStatesByEvent(eventsNeedingModuleState(events, defaultEventId));
  // A networking report keeps its page in the menus after the module is turned off (#87).
  const openReportEvents = await eventsWithOpenReports([...modulesByEvent.keys()]).catch(() => new Set<string>());
  // Club forms (#610): one answer per user, from the same helper `resolveStaffViewer`
  // uses (system admin, or EVENT_ADMIN of any event that has not ended).
  // The admin role switcher (#1225): the roles held (read from the database now, so a revoke applies at once) and what is
  // waiting in each. The counts are for the pills and the Home tab's Needs you count (#1568); a count that cannot be read is left off, never shown as zero.
  const adminRoleView = await resolveAdminRoleView(user);
  // A Site content editor who is not a system administrator reaches Homepage & site content from the sidebar (#111).
  const siteContentEditor = !isSystemAdmin && (await canManageSiteContent(user));
  // A Youth Admin (#1685) gets the Youth directory in the Clubs area and in Find a page; a system administrator has it already.
  const youthDirectory = !isSystemAdmin && (await isActiveYouthAdministrator(user.id));
  // A Union Admin (#2365) can create events, and has no club health records.
  const unionAdministrator = !isSystemAdmin && (await hasActiveUnionAdministratorGrant(user.id));
  const unionOnlyClubs = unionAdministrator && (await isUnionOnlyClubsAdministrator(user.id));
  const clubFormsAccess = staffClubFormsAccess(
    user,
    events
      // Real event administrator assignments only: a Youth Admin's derived role at Camp Heritage does not open Club forms.
      .filter((event) => adminRoleView.roles.eventAdminEventIds.includes(event.id))
      .map((event) => ({ role: "EVENT_ADMIN", event: { timezone: event.timezone, endsAt: event.endsAt } })),
    new Date(),
    adminRoleView.roles.clubsAdministrator,
  ).isStaff;
  const adminRoleCounts: AdminRoleCounts = {};
  const eventAdminEventIds = adminRoleView.roles.eventAdminEventIds;
  await Promise.all([
    eventAdminEventIds.length > 0
      ? countEventsAdminWaiting(eventAdminEventIds, new Date()).then((count) => { adminRoleCounts.EVENTS_ADMIN = count; }).catch(() => undefined)
      : undefined,
    adminRoleView.roles.clubsAdministrator || isSystemAdmin
      ? countWaitingNewClubApplications(isSystemAdmin ? "SYSTEM_ADMIN" : "CLUBS_ADMIN").then((count) => { adminRoleCounts.CLUBS_ADMIN = count; }).catch(() => undefined)
      : undefined,
    isSystemAdmin
      ? getAdminAttentionSummary().then((summary) => {
        // A summary with an unreadable alert check understates the total, so the pill and the Home tab's count are left off; an unreadable review-only list is not in the total (#1568).
        if (attentionTotalIsComplete(summary)) adminRoleCounts.SYSTEM_ADMIN = summary.total;
      }).catch(() => undefined)
      : undefined,
  ]);
  const shellEvents = events.map((event) => ({
    id: event.id,
    slug: event.slug,
    name: event.name,
    archived: event.archivedAt !== null,
    permissions: permissionsByEvent.get(event.id) ?? [],
    clubEvent: event.audience === "CLUB",
    hiddenCardKeys: modulesByEvent.has(event.id)
      ? [...disabledModuleCardKeys(modulesByEvent.get(event.id)!.effective)].filter((key) => key !== "networking" || !openReportEvents.has(event.id))
      : undefined,
    dataPresentModules: modulesByEvent.has(event.id) ? [...(modulesByEvent.get(event.id)!.dataPresent ?? [])] : undefined,
    removableModules: isSystemAdmin && modulesByEvent.has(event.id) ? removableModuleKeys(modulesByEvent.get(event.id)!) : undefined,
    clubFormsAccess,
    clubOversight: event.audience === "CLUB"
      && (isSystemAdmin || rolesByEvent.get(event.id) === "EVENT_ADMIN"),
  }));
  const attendeeAccountAvailable = Boolean(
    await findSwitchableAttendeeAccountForStaff(user.email, user.id),
  );
  const acting = await currentStaffActingContext();
  const { productName } = await loadBranding();
  // The header's round photo (#1640): one indexed lookup. A failed lookup shows the usual icon rather than breaking the shell.
  const accountPhotoUrl = photoUrlFor(user.id, (await getProfilePhotoState(user.id).catch(() => null))?.version);

  return (
    <Suspense fallback={<div className="shell-loading">Loading {productName}…</div>}>
      <ActAsBanner acting={acting} inShell />
      <AppShell
        attendeeAccountAvailable={attendeeAccountAvailable}
        autoSelected={autoSelected}
        defaultEventId={defaultEventId}
        events={shellEvents}
        user={user}
        accountPhotoUrl={accountPhotoUrl}
        siteContentEditor={siteContentEditor}
        youthDirectory={youthDirectory}
        unionAdministrator={unionAdministrator}
        adminRoleView={adminRoleView.held.length > 0 ? { held: adminRoleView.held, active: adminRoleView.active, counts: adminRoleCounts, healthImport: healthRecordsEnabled() && !unionOnlyClubs } : null}
      >
        {children}
      </AppShell>
    </Suspense>
  );
}
