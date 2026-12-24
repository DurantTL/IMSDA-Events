import "server-only";

import { buildSearchDestinations, type SearchDestination } from "@/components/destination-search-model";
import { buildStaffNavigation } from "@/components/staff-navigation-model";
import { resolveShellEvent } from "@/components/shell-event-selection";
import { isActiveYouthAdministrator, resolveAdminRoleView } from "@/modules/access/admin-roles";
import { isUnionOnlyClubsAdministrator } from "@/modules/access/club-event-access";
import { hasActiveUnionAdministratorGrant } from "@/modules/access/union-copy";
import { listActiveEventPermissionsForUser, listActiveEventRolesForUser } from "@/modules/access/membership-repository";
import { canManageSiteContent } from "@/modules/access/site-content-editor";
import { eventPermissions } from "@/modules/access/permissions";
import { staffClubFormsAccess } from "@/modules/club-forms/access";
import { disabledModuleCardKeys } from "@/modules/event-modules/catalog";
import { eventsNeedingModuleState } from "@/modules/event-modules/shell-scope";
import { moduleStatesByEvent } from "@/modules/event-modules/service";
import { loadWorkspaceEventContext } from "@/modules/events/selection";
import { healthRecordsEnabled } from "@/modules/health-records/flag";

/**
 * The "Pages" chip of the full results page (#2109): the pages and tasks the header search lists, built on the server the way
 * the staff shell builds them for the header (`WorkspaceShell` then `AppShell`): the same selected event (`?event=`, else the
 * default), this viewer's permissions on it, club oversight, the module rules, the Clubs Administrator view, Site content
 * editor and Youth Admin. The matcher is the header's own (`searchDestinations`), so no page a menu hides is ever listed.
 * Nothing here reads a record: it is menu data only.
 */
export async function loadStaffSearchDestinations(user: { id: string; email: string; globalRole?: string | null; [key: string]: unknown }, requestedEventId: string | null): Promise<SearchDestination[]> {
  // Same event context as the workspace layout, which lets a /search request through for staff with no event.
  const { defaultEventId, events } = await loadWorkspaceEventContext({ anyStaffWithoutEvents: true });
  const isSystemAdmin = user.globalRole === "SYSTEM_ADMIN";
  const selected = resolveShellEvent({ requestedEventId, events, seenEventId: null, defaultEventId });
  const rolesByEvent = isSystemAdmin ? new Map() : await listActiveEventRolesForUser(user.id, events.map((event) => event.id));
  const permissions = !selected ? [] : isSystemAdmin ? [...eventPermissions] : ((await listActiveEventPermissionsForUser(user.id, [selected.id])).get(selected.id) ?? []);
  const modulesByEvent = await moduleStatesByEvent(eventsNeedingModuleState(events, defaultEventId));
  const adminRoleView = await resolveAdminRoleView(user as Parameters<typeof resolveAdminRoleView>[0]);
  const siteContentEditor = !isSystemAdmin && (await canManageSiteContent(user as Parameters<typeof canManageSiteContent>[0]));
  const youthDirectory = !isSystemAdmin && (await isActiveYouthAdministrator(user.id));
  const unionAdministrator = !isSystemAdmin && (await hasActiveUnionAdministratorGrant(user.id));
  const unionOnlyClubs = unionAdministrator && (await isUnionOnlyClubsAdministrator(user.id));
  const clubFormsAccess = staffClubFormsAccess(
    user as Parameters<typeof staffClubFormsAccess>[0],
    events
      // Real event administrator assignments only: a Youth Admin's derived role at Camp Heritage does not open Club forms.
      .filter((event) => adminRoleView.roles.eventAdminEventIds.includes(event.id))
      .map((event) => ({ role: "EVENT_ADMIN", event: { timezone: event.timezone, endsAt: event.endsAt } })),
    new Date(),
    adminRoleView.roles.clubsAdministrator,
  ).isStaff;
  const selectedEvent = selected
    ? {
      id: selected.id,
      permissions,
      clubEvent: selected.audience === "CLUB",
      clubOversight: selected.audience === "CLUB" && (isSystemAdmin || rolesByEvent.get(selected.id) === "EVENT_ADMIN"),
      clubFormsAccess,
      hiddenCardKeys: modulesByEvent.has(selected.id) ? [...disabledModuleCardKeys(modulesByEvent.get(selected.id)!.effective)] : undefined,
    }
    : undefined;
  // The shell's own navigation model decides the held roles, the Health Record flag and the module-hidden cards, so they cannot drift.
  const nav = buildStaffNavigation({
    pathname: "/search",
    search: new URLSearchParams(),
    isSystemAdmin,
    adminRoleView: adminRoleView.held.length > 0 ? { held: adminRoleView.held, active: adminRoleView.active, counts: {}, healthImport: healthRecordsEnabled() && !unionOnlyClubs } : null,
    siteContentEditor,
    youthDirectory,
    unionAdministrator,
    hasEvents: events.length > 0,
    selectedEvent,
  });
  return buildSearchDestinations({
    isSystemAdmin,
    selectedEventId: selectedEvent?.id ?? "",
    permissions: [...permissions],
    clubOversight: Boolean(selectedEvent?.clubOversight),
    clubEvent: Boolean(selectedEvent?.clubEvent),
    clubFormsAccess: Boolean(selectedEvent?.clubFormsAccess),
    hiddenCardKeys: nav.moreContext.hiddenCardKeys,
    clubsAdmin: nav.viewer.held.includes("CLUBS_ADMIN") ? { healthImport: nav.viewer.healthImport } : undefined,
    siteContentEditor,
    youthDirectory,
    unionAdministrator,
  });
}
