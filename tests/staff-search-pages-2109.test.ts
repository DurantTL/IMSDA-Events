import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The "Pages" list of the full results page (#2109): `loadStaffSearchDestinations` builds the header search's pages and tasks
 * on the server, the way the staff shell does. Repositories and services are mocked; the navigation and search models stay
 * real. Synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  roles: vi.fn(),
  permissions: vi.fn(),
  modules: vi.fn(),
  adminRoleView: vi.fn(),
  siteContent: vi.fn(),
  youth: vi.fn(),
  health: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/events/selection", () => ({ loadWorkspaceEventContext: mocks.context }));
vi.mock("@/modules/access/membership-repository", () => ({
  listActiveEventRolesForUser: mocks.roles,
  listActiveEventPermissionsForUser: mocks.permissions,
}));
vi.mock("@/modules/event-modules/service", () => ({ moduleStatesByEvent: mocks.modules }));
vi.mock("@/modules/access/admin-roles", () => ({ resolveAdminRoleView: mocks.adminRoleView, isActiveYouthAdministrator: mocks.youth }));
vi.mock("@/modules/access/site-content-editor", () => ({ canManageSiteContent: mocks.siteContent }));
vi.mock("@/modules/health-records/flag", () => ({ healthRecordsEnabled: mocks.health }));

import { loadStaffSearchDestinations } from "@/modules/staff-search/pages";
import { eventModuleCatalog } from "@/modules/event-modules/catalog";
import type { EventPermission } from "@/modules/access/permissions";

const generalEvent = { id: "evt_general", name: "Synthetic Retreat", audience: "GENERAL", timezone: "America/Chicago", endsAt: new Date("2027-03-01T18:00:00Z") };
const clubEvent = { id: "evt_club", name: "Synthetic Camporee", audience: "CLUB", timezone: "America/Chicago", endsAt: new Date("2027-03-01T18:00:00Z") };

const user = { id: "usr_synthetic", email: "staff@example.test", globalRole: null as string | null };
const systemAdmin = { ...user, id: "usr_synthetic_sysadmin", globalRole: "SYSTEM_ADMIN" };

const noAdminRoles = { roles: { systemAdmin: false, clubsAdministrator: false, eventAdminEventIds: [] }, held: [], active: null };
const clubsAdminRoles = { roles: { systemAdmin: false, clubsAdministrator: true, eventAdminEventIds: [] }, held: ["CLUBS_ADMIN"], active: "CLUBS_ADMIN" };
const systemAdminRoles = { roles: { systemAdmin: true, clubsAdministrator: true, eventAdminEventIds: [] }, held: ["SYSTEM_ADMIN", "CLUBS_ADMIN"], active: "SYSTEM_ADMIN" };

function setup(options: { events?: typeof generalEvent[]; defaultEventId?: string | null; role?: string; permissions?: EventPermission[]; adminRoleView?: unknown } = {}) {
  const events = options.events ?? [generalEvent];
  mocks.context.mockResolvedValue({ user, events, defaultEventId: options.defaultEventId === undefined ? events[0]?.id ?? null : options.defaultEventId, autoSelected: false });
  mocks.roles.mockResolvedValue(new Map(events.map((event) => [event.id, options.role ?? "EVENT_ADMIN"])));
  mocks.permissions.mockImplementation(async (_userId: string, eventIds: string[]) => new Map(eventIds.map((id) => [id, options.permissions ?? ["VIEW_EVENT"]])));
  mocks.modules.mockResolvedValue(new Map());
  mocks.adminRoleView.mockResolvedValue(options.adminRoleView ?? noAdminRoles);
  mocks.siteContent.mockResolvedValue(false);
  mocks.youth.mockResolvedValue(false);
  mocks.health.mockReturnValue(false);
}

const scopes = (list: Array<{ scope: string }>) => new Set(list.map((item) => item.scope));
const hrefs = (list: Array<{ href: string }>) => list.map((item) => item.href.split("?")[0]);

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-04T15:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("loadStaffSearchDestinations (#2109)", () => {
  it("lists event setup pages only for a viewer who holds CONFIGURE_EVENT on the selected event", async () => {
    setup({ permissions: ["VIEW_EVENT"] });
    const without = await loadStaffSearchDestinations(user, null);
    expect(hrefs(without.filter((item) => item.scope === "Event"))).not.toContain("/more/event-settings");
    expect(hrefs(without)).not.toContain("/more/attendee-configuration");

    setup({ permissions: ["VIEW_EVENT", "CONFIGURE_EVENT"] });
    const withSetup = await loadStaffSearchDestinations(user, null);
    const eventPages = hrefs(withSetup.filter((item) => item.scope === "Event"));
    expect(eventPages).toContain("/more/event-settings");
    expect(eventPages).toContain("/more/attendee-configuration");
    expect(withSetup.find((item) => item.href.startsWith("/more/event-settings"))?.href).toContain("event=evt_general");
  });

  it("asks for permissions only on the selected event", async () => {
    setup({ events: [generalEvent, clubEvent], defaultEventId: generalEvent.id, permissions: ["VIEW_EVENT"] });
    await loadStaffSearchDestinations(user, clubEvent.id);
    expect(mocks.permissions).toHaveBeenCalledTimes(1);
    expect(mocks.permissions).toHaveBeenCalledWith(user.id, [clubEvent.id]);

    mocks.permissions.mockClear();
    await loadStaffSearchDestinations(user, null);
    expect(mocks.permissions).toHaveBeenCalledWith(user.id, [generalEvent.id]);
  });

  it("selects no event, and lists no Event pages, for a requested event the viewer is not a member of", async () => {
    setup({ permissions: ["VIEW_EVENT", "CONFIGURE_EVENT"] });
    const list = await loadStaffSearchDestinations(user, "evt_not_mine");
    expect(scopes(list).has("Event")).toBe(false);
    expect(mocks.permissions).not.toHaveBeenCalled();
    expect(hrefs(list)).toContain("/profile");
  });

  it("selects no event when the viewer has none at all", async () => {
    setup({ events: [], defaultEventId: null });
    const list = await loadStaffSearchDestinations(user, null);
    expect(scopes(list).has("Event")).toBe(false);
    expect(mocks.permissions).not.toHaveBeenCalled();
  });

  it("hides a module's destination while the module is off for the selected event, and shows it when on", async () => {
    const honors = eventModuleCatalog.find((definition) => definition.key === "honors")!;
    setup({ events: [clubEvent], permissions: ["VIEW_EVENT", "CONFIGURE_EVENT"] });

    mocks.modules.mockResolvedValue(new Map([[clubEvent.id, { effective: new Set() }]]));
    const off = await loadStaffSearchDestinations(user, null);
    expect(hrefs(off)).not.toContain(honors.routes[0]);
    expect(mocks.modules).toHaveBeenCalledWith([clubEvent.id]);

    mocks.modules.mockResolvedValue(new Map([[clubEvent.id, { effective: new Set(["honors"]) }]]));
    const on = await loadStaffSearchDestinations(user, null);
    expect(hrefs(on)).toContain(honors.routes[0]);
  });

  it("gives a system administrator the System destinations, and every event permission without a lookup", async () => {
    setup({ adminRoleView: systemAdminRoles });
    mocks.context.mockResolvedValue({ user: systemAdmin, events: [generalEvent], defaultEventId: generalEvent.id, autoSelected: false });
    const list = await loadStaffSearchDestinations(systemAdmin, null);
    expect(scopes(list).has("System")).toBe(true);
    expect(hrefs(list.filter((item) => item.scope === "Event"))).toContain("/more/event-settings");
    expect(mocks.permissions).not.toHaveBeenCalled();
    expect(mocks.roles).not.toHaveBeenCalled();
  });

  it("gives a Clubs Administrator the Clubs destinations and no System ones", async () => {
    setup({ adminRoleView: clubsAdminRoles });
    const list = await loadStaffSearchDestinations(user, null);
    expect(scopes(list).has("Clubs")).toBe(true);
    expect(scopes(list).has("System")).toBe(false);
  });

  it("gives a plain event admin neither System nor Clubs destinations", async () => {
    setup({ permissions: ["VIEW_EVENT", "CONFIGURE_EVENT"] });
    const list = await loadStaffSearchDestinations(user, null);
    expect(scopes(list).has("System")).toBe(false);
    expect(scopes(list).has("Clubs")).toBe(false);
    expect(scopes(list).has("Event")).toBe(true);
  });
});
