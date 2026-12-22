import { createElement } from "react";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/overview",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams("event=event_1"),
}));
vi.mock("@/components/sign-out-button", () => ({
  SignOutButton: () => createElement("button", { type: "button" }, "Sign out"),
}));

import { AppShell } from "@/components/app-shell";
import { MoreLauncherPanel } from "@/components/more-launcher";
import { readFileSync } from "node:fs";
import {
  desktopBreakpointQuery,
  filterLauncherCards,
  firstLauncherMatch,
  launcherSearchStatus,
  omitSidebarDuplicates,
  omitSidebarFooterLinks,
  isPlainClick,
  launcherFooterLinks,
  launcherGroups,
  moduleRequestsEnabled,
  nextLauncherIndex,
  returnsFocusToTrigger,
} from "@/components/more-launcher-model";
import { buildMoreDirectoryCards, moreDirectoryGroupOrder, sidebarSections, type MoreDirectoryContext } from "@/components/staff-navigation";
import { eventPermissions, type EventPermission } from "@/modules/access/permissions";
import { buildEventModulesView, removableModuleKeys } from "@/components/event-modules-page-model";
import { alwaysOnModuleKeys, disabledModuleCardKeys, eventModuleCatalog, eventModuleKeys, moduleForCard, type EventModuleKey } from "@/modules/event-modules/catalog";

/** The More launcher (#741 slice 2): grouping, role limits, footers, keyboard and focus rules. Synthetic data only. */

const allPermissions: readonly EventPermission[] = eventPermissions;

function cardsFor(overrides: Partial<MoreDirectoryContext> & { enabled?: readonly EventModuleKey[] } = {}) {
  const { enabled = eventModuleKeys, ...context } = overrides;
  return buildMoreDirectoryCards({
    permissions: allPermissions,
    clubOversight: true,
    clubEvent: true,
    isSystemAdmin: false,
    clubFormsAccess: true,
    eventQuery: "?event=event_1",
    hiddenCardKeys: disabledModuleCardKeys(new Set(enabled)),
    ...context,
  });
}
const keysOf = (cards: ReturnType<typeof cardsFor>) => launcherGroups(cards).flatMap((group) => group.cards.map((card) => card.key));

describe("launcher grouping", () => {
  it("lists Event tools, Sales & content, People & clubs, Reports in that order, with allowed cards only", () => {
    const groups = launcherGroups(cardsFor({ isSystemAdmin: true }));
    expect(groups.map((group) => group.label)).toEqual(["Event tools", "Sales & content", "People & clubs", "Reports"]);
    expect(groups.map((group) => group.group)).toEqual(moreDirectoryGroupOrder);
    expect(groups.flatMap((group) => group.cards).every((card) => card.allowed)).toBe(true);
  });

  it("leaves out the groups with nothing the viewer may open (finance staff: no Event tools, no People & clubs)", () => {
    const groups = launcherGroups(cardsFor({ permissions: ["MANAGE_FINANCE"], clubOversight: false, clubEvent: false, clubFormsAccess: false }));
    expect(groups.map((group) => group.group)).toEqual(["content-sales", "reports"]);
    expect(keysOf(cardsFor({ permissions: ["MANAGE_FINANCE"], clubOversight: false, clubEvent: false, clubFormsAccess: false }))).toEqual(["meals", "promo-codes", "day-passes", "health"]);
  });

  it("is empty for staff whose only permission opens no More destination", () => {
    expect(launcherGroups(cardsFor({ permissions: ["MANAGE_CHECK_IN"], clubOversight: false, clubEvent: false, clubFormsAccess: false }))).toEqual([]);
  });

  it("lists a module's card only while the module is on", () => {
    const withAll = keysOf(cardsFor());
    const withoutMerch = keysOf(cardsFor({ enabled: eventModuleKeys.filter((key) => key !== "merchandise") }));
    expect(withAll).toContain("merchandise");
    expect(withoutMerch).not.toContain("merchandise");
    expect(withoutMerch).toEqual(withAll.filter((key) => key !== "merchandise"));
  });

  it("never lists a disabled module, even for a system administrator (the Event modules page lists those)", () => {
    const keys = keysOf(cardsFor({ isSystemAdmin: true, enabled: ["public-content"] }));
    for (const definition of eventModuleCatalog.filter((entry) => !entry.alwaysOn)) expect(keys).not.toContain(definition.cardKey);
    expect(keys).toContain("event-content");
  });

  it("does not let a module being on grant a card the role cannot open", () => {
    const keys = keysOf(cardsFor({ permissions: ["VIEW_EVENT"], clubOversight: false, clubFormsAccess: false, enabled: eventModuleKeys.filter((key) => key !== "emergency-plans") }));
    expect(keys).toEqual(["event-staffing"]);
  });

  it("lists Event staffing for event staff with the event view only while its module is on, never for kitchen-only staff (#1678)", () => {
    const readOnly = { permissions: ["VIEW_EVENT"] as EventPermission[], clubOversight: false, clubFormsAccess: false };
    expect(keysOf(cardsFor({ ...readOnly, enabled: eventModuleKeys }))).toContain("event-staffing");
    expect(keysOf(cardsFor({ ...readOnly, enabled: eventModuleKeys.filter((key) => key !== "event-staffing") }))).not.toContain("event-staffing");
    expect(keysOf(cardsFor({ permissions: ["MANAGE_KITCHEN_COUNTS"], clubOversight: false, clubFormsAccess: false, enabled: eventModuleKeys }))).not.toContain("event-staffing");
  });

  it("lists the emergency plan for read-only event staff only while its module is on (#114)", () => {
    const readOnly = { permissions: ["VIEW_EVENT"] as EventPermission[], clubOversight: false, clubFormsAccess: false };
    expect(keysOf(cardsFor({ ...readOnly, enabled: eventModuleKeys }))).toEqual(["emergency-plans", "event-staffing"]);
    expect(keysOf(cardsFor({ ...readOnly, enabled: [] }))).toEqual([]);
    // The shell passes the always-on state when none was loaded, which leaves the card off.
    expect(keysOf(cardsFor({ ...readOnly, enabled: alwaysOnModuleKeys }))).toEqual([]);
    // Viewing needs VIEW_EVENT: kitchen-only staff never get it.
    expect(keysOf(cardsFor({ permissions: ["MANAGE_KITCHEN_COUNTS"], clubOversight: false, clubFormsAccess: false, enabled: eventModuleKeys }))).toEqual([]);
  });
});

describe("phone More keeps every universal tool", () => {
  const universal = ["event-settings", "attendee-configuration", "tags", "registration-builder", "promo-codes", "staff", "imports", "reports", "health", "club-forms"];

  it("lists each existing universal tool alongside the enabled modules, with every module off", () => {
    const keys = keysOf(cardsFor({ enabled: ["public-content"], isSystemAdmin: true }));
    for (const key of universal) expect(keys).toContain(key);
  });

  it("matches the allowed cards one for one, so the launcher and the directory cannot drift", () => {
    const cards = cardsFor();
    expect(keysOf(cards).sort()).toEqual(cards.filter((card) => card.allowed).map((card) => card.key).sort());
  });

  it("treats no universal tool as a module", () => {
    for (const key of universal) expect(moduleForCard(key)).toBeUndefined();
  });
});

describe("Club forms stay reachable", () => {
  it("is offered to system admins and Event Admins on a general event with every module off, and never to anyone else", () => {
    const base = { enabled: ["public-content"] as const, clubOversight: false, clubEvent: false };
    expect(keysOf(cardsFor({ ...base, isSystemAdmin: true, clubFormsAccess: true }))).toContain("club-forms");
    expect(keysOf(cardsFor({ ...base, clubFormsAccess: true }))).toContain("club-forms");
    expect(keysOf(cardsFor({ ...base, clubFormsAccess: false }))).not.toContain("club-forms");
  });
});

describe("launcher footer", () => {
  it("offers a system administrator Event features, linking to /more/features for the event (#965)", () => {
    expect(launcherFooterLinks({ isSystemAdmin: true, eventQuery: "?event=event_1" })).toEqual([
      { key: "event-features", label: "Event features", href: "/more/features?event=event_1" },
    ]);
  });

  it("offers an Event Admin Event features, Event setup and activity plus Request a feature, now that requests exist (#741 slice 3, #965)", () => {
    expect(moduleRequestsEnabled).toBe(true);
    expect(launcherFooterLinks({ isSystemAdmin: false, canRequestFeature: true, eventQuery: "?event=event_1" })).toEqual([
      { key: "event-features", label: "Event features", href: "/more/features?event=event_1" },
      { key: "event-modules", label: "Event setup and activity", href: "/more?event=event_1" },
      { key: "request-feature", label: "Request a feature", href: "/more?event=event_1#request-a-feature" },
    ]);
    // Anyone who may not request gets no link, and a system administrator turns modules on directly.
    expect(launcherFooterLinks({ isSystemAdmin: false, eventQuery: "?event=event_1" }).map((link) => link.key)).toEqual(["event-features", "event-modules"]);
    expect(launcherFooterLinks({ isSystemAdmin: true, canRequestFeature: true, eventQuery: "?event=event_1" }).map((link) => link.key)).toEqual(["event-features"]);
  });

  it("is ready to offer Request a feature, only where permitted, once the flag is on", () => {
    expect(launcherFooterLinks({ isSystemAdmin: false, canRequestFeature: true, requestsEnabled: true, eventQuery: "?event=event_1" }).map((link) => link.label)).toEqual(["Event features", "Event setup and activity", "Request a feature"]);
    expect(launcherFooterLinks({ isSystemAdmin: false, canRequestFeature: false, requestsEnabled: true, eventQuery: "?event=event_1" }).map((link) => link.label)).toEqual(["Event features", "Event setup and activity"]);
  });
});

describe("keyboard and focus rules", () => {
  it("moves with the arrow keys in reading order and wraps at both ends", () => {
    expect(nextLauncherIndex(0, 5, "ArrowDown")).toBe(1);
    expect(nextLauncherIndex(4, 5, "ArrowDown")).toBe(0);
    expect(nextLauncherIndex(0, 5, "ArrowUp")).toBe(4);
    expect(nextLauncherIndex(3, 5, "ArrowUp")).toBe(2);
    expect(nextLauncherIndex(-1, 5, "ArrowDown")).toBe(0);
    expect(nextLauncherIndex(2, 5, "Home")).toBe(0);
    expect(nextLauncherIndex(2, 5, "End")).toBe(4);
  });

  it("ignores other keys and an empty list", () => {
    expect(nextLauncherIndex(1, 5, "a")).toBeNull();
    expect(nextLauncherIndex(0, 0, "ArrowDown")).toBeNull();
  });

  it("returns focus to the trigger on Escape and on the trigger itself, but not after an outside click or navigation", () => {
    expect(returnsFocusToTrigger("escape")).toBe(true);
    expect(returnsFocusToTrigger("toggle")).toBe(true);
    expect(returnsFocusToTrigger("outside")).toBe(false);
    expect(returnsFocusToTrigger("navigate")).toBe(false);
  });

  it("opens only on a plain left click, so a modified click still opens the link", () => {
    const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
    expect(isPlainClick(click)).toBe(true);
    expect(isPlainClick({ ...click, metaKey: true })).toBe(false);
    expect(isPlainClick({ ...click, ctrlKey: true })).toBe(false);
    expect(isPlainClick({ ...click, button: 1 })).toBe(false);
  });
});

describe("launcher panel markup", () => {
  const render = (isSystemAdmin: boolean, variant: "sidebar" | "tab" = "sidebar") => renderToStaticMarkup(
    createElement(MoreLauncherPanel, { cards: cardsFor({ isSystemAdmin }), isSystemAdmin, eventQuery: "?event=event_1", variant }),
  );

  it("is a labelled dialog with a link per card, grouped in order", () => {
    const markup = render(true);
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-label="More tools"');
    const positions = ["Event tools", "Sales &amp; content", "People &amp; clubs", "Reports"].map((label) => markup.indexOf(`>${label}</h2>`));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(markup).toContain('href="/more/event-settings?event=event_1"');
    expect(markup).toContain('href="/more/club-forms?event=event_1"');
  });

  it("shows Event features to everyone, the old Manage event modules link to no one, and Event setup and activity to staff who are not system administrators", () => {
    expect(render(true)).toContain('data-footer="event-features"');
    expect(render(true)).toContain(">Event features<");
    expect(render(true)).toContain('href="/more/features?event=event_1"');
    expect(render(true)).not.toContain("Manage event modules");
    expect(render(false)).toContain(">Event features<");
    expect(render(false)).not.toContain("Manage event modules");
    expect(render(false)).toContain(">Event setup and activity<");
    expect(render(false)).toContain('href="/more?event=event_1"');
    expect(render(false)).not.toContain("Request a feature");
    expect(render(true)).not.toContain("Request a feature");
  });

  it("makes the phone sheet modal and the desktop popover non-modal", () => {
    expect(render(false, "tab")).toContain('aria-modal="true"');
    expect(render(false, "sidebar")).not.toContain("aria-modal");
  });

  it("uses the sheet class on a phone and the popover class on desktop", () => {
    expect(render(false, "tab")).toContain("more-launcher-tab");
    expect(render(false, "sidebar")).toContain("more-launcher-sidebar");
  });
});

describe("turning a module off from the launcher (#810)", () => {
  const everyStored = new Set<EventModuleKey>(eventModuleKeys);
  const renderWith = (isSystemAdmin: boolean, eventId: string | null = "event_1", removableModules: readonly string[] = removableModuleKeys({ stored: everyStored, dataForced: new Set() })) => renderToStaticMarkup(
    createElement(MoreLauncherPanel, { cards: cardsFor({ isSystemAdmin }), isSystemAdmin, eventQuery: "?event=event_1", eventId: eventId ?? undefined, removableModules, variant: "sidebar" }),
  );

  it("gives a system administrator a Turn off control on each switchable module card, and none on the universal tools", () => {
    const markup = renderWith(true);
    const switchable = eventModuleCatalog.filter((definition) => !definition.alwaysOn && definition.cardKey);
    expect(switchable.length).toBeGreaterThan(0);
    for (const definition of switchable) {
      if (markup.includes(`data-card="${definition.cardKey}"`)) expect(markup).toContain(`aria-label="Turn off ${definition.title}"`);
    }
    expect(markup).toContain('data-module-toggle="merchandise"');
    // Event settings and the other universal tools are never switchable.
    expect(markup).toContain('data-card="event-settings"');
    expect(markup).not.toContain('aria-label="Turn off Event settings"');
    for (const definition of eventModuleCatalog.filter((entry) => entry.alwaysOn)) {
      expect(markup).not.toContain(`aria-label="Turn off ${definition.title}"`);
    }
  });

  it("offers Turn off only where the server allows it: no button for a module its data keeps on or one with no stored row", () => {
    const stored = new Set<EventModuleKey>(["merchandise", "honors"]);
    const dataForced = new Set<EventModuleKey>(["merchandise"]);
    const removable = removableModuleKeys({ stored, dataForced });
    expect(removable).toEqual(["honors"]);
    const markup = renderWith(true, "event_1", removable);
    expect(markup).toContain('data-card="merchandise"');
    expect(markup).not.toContain('aria-label="Turn off Merchandise"');
    expect(markup).toContain('data-module-toggle="honors"');
    // A module with no stored row (on only through its data) has none either, and nothing removable means no toggles.
    expect(removableModuleKeys({ stored: new Set(), dataForced: new Set(["merchandise"]) })).toEqual([]);
    expect(renderWith(true, "event_1", [])).not.toContain("data-module-toggle");
    // Always-on modules are never removable.
    for (const definition of eventModuleCatalog.filter((entry) => entry.alwaysOn)) {
      expect(removableModuleKeys({ stored: everyStored, dataForced: new Set() })).not.toContain(definition.key);
    }
  });

  it("lists the same removable set as the Event modules page's Turn off buttons", () => {
    const cards = cardsFor({ isSystemAdmin: true });
    const stored = new Set<EventModuleKey>(["merchandise", "honors", "attendee-community"]);
    const dataForced = new Set<EventModuleKey>(["merchandise"]);
    const view = buildEventModulesView({ cards, stored, effective: stored, dataPresent: dataForced, dataForced, isSystemAdmin: true, audience: "CLUB" });
    const onPage = view.enabled.filter((entry) => entry.canToggle).map((entry) => entry.definition.key).sort();
    expect(onPage).toEqual([...removableModuleKeys({ stored, dataForced })].sort());
  });

  it("moves focus back to the opener on Cancel or Escape, refocuses a card after a turn-off, and makes the rest of the panel inert while the confirm is open", () => {
    const source = readFileSync("components/more-launcher.tsx", "utf8");
    expect(source).toContain("openerRef.current = event.currentTarget");
    expect(source).toMatch(/function cancelConfirm\(\) \{\s*pendingFocus\.current = \{ kind: "opener" \};/);
    expect(source).toContain("onClick={cancelConfirm}");
    expect(source).toMatch(/event\.key === "Escape"\) \{\s*event\.preventDefault\(\);\s*cancelConfirm\(\);/);
    expect(source).toContain('pendingFocus.current = { kind: "card"');
    expect(source.match(/inert=\{confirming \? true : undefined\}/g)).toHaveLength(3);
  });

  it("shows an Event Admin the enabled modules with no toggles at all", () => {
    const markup = renderWith(false);
    expect(markup).toContain('data-card="merchandise"');
    expect(markup).not.toContain("more-launcher-toggle");
    expect(markup).not.toContain("data-module-toggle");
    expect(markup).not.toContain("Turn off");
  });

  it("shows no toggle without a selected event, even to a system administrator", () => {
    expect(renderWith(true, null)).not.toContain("data-module-toggle");
  });

  it("asks first, says the data is kept, and reuses the existing disable route and its audit", () => {
    const source = readFileSync("components/more-launcher.tsx", "utf8");
    expect(source).toContain('role="alertdialog"');
    expect(source).toContain("The data is kept");
    expect(source).toMatch(/modules\/\$\{encodeURIComponent\(confirming\.moduleKey\)\}`, \{ method: "DELETE" \}/);
    // Cancel is the first focus, and Escape closes the confirm before the launcher.
    expect(source).toContain("cancelRef.current?.focus()");
  });

  it("leaves an Event Admin without a toggle in the shell too", () => {
    const AppShellElement = AppShell as ComponentType<Omit<Parameters<typeof AppShell>[0], "children">>;
    const markup = renderToStaticMarkup(
      createElement(
        AppShellElement,
        {
          events: [{ id: "event_1", slug: "club-camporee", name: "Club Camporee", permissions: allPermissions, clubEvent: true, clubOversight: true }],
          user: { displayName: "Riley Event Admin", email: "riley@imsda-events.test" },
        },
        createElement("p", null, "Workspace content"),
      ),
    );
    expect(markup).not.toContain("more-launcher-toggle");
  });
});

describe("launcher in the shell", () => {
  const AppShellElement = AppShell as ComponentType<Omit<Parameters<typeof AppShell>[0], "children">>;
  const shell = (extra: Record<string, unknown> = {}, user: { globalRole?: "SYSTEM_ADMIN" | null } = {}) => renderToStaticMarkup(
    createElement(
      AppShellElement,
      {
        events: [{ id: "event_1", slug: "club-camporee", name: "Club Camporee", permissions: allPermissions, clubEvent: true, clubOversight: true, ...extra }],
        user: { displayName: "Riley Event Admin", email: "riley@imsda-events.test", ...user },
      },
      createElement("p", null, "Workspace content"),
    ),
  );

  it("keeps More last in the phone bar, as a link that opens the launcher, and All event tools last in the Event setup views", () => {
    const markup = shell();
    // Desktop: no sidebar and no More item; the /more directory is the Event setup tab's "All event tools" view.
    expect(markup).not.toContain('class="sidebar"');
    expect(markup).toContain('href="/more?event=event_1"');
    const tabs = markup.slice(markup.indexOf('aria-label="Mobile navigation"'));
    // Home (#1568), Events, Check-in and More: Home is its own page now, so it no longer folds into Events.
    expect(tabs.match(/<a /g)).toHaveLength(4);
    expect(tabs.indexOf('href="/home?event=event_1"')).toBeGreaterThan(-1);
    expect(tabs.indexOf('href="/home?event=event_1"')).toBeLessThan(tabs.indexOf("/overview?event=event_1"));
    expect(tabs.lastIndexOf("/more?event=event_1")).toBeGreaterThan(tabs.lastIndexOf("/check-in?event=event_1"));
    expect(tabs).toContain('aria-haspopup="dialog"');
  });

  it("renders the launcher closed, and has no sidebar collapse button", () => {
    const markup = shell();
    expect(markup).not.toContain('role="dialog"');
    expect(markup).not.toContain("sidebar-toggle");
    expect(markup).not.toContain("Collapse sidebar");
  });

  it("no longer pins the club directory in the sidebar", () => {
    expect(shell()).not.toContain("nav-group-label\">Clubs and churches");
  });
});

describe("phone sheet breakpoint", () => {
  it("closes at the same width the stylesheet switches from the phone layout", () => {
    expect(desktopBreakpointQuery).toBe("(min-width: 801px)");
    const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    expect(css).toContain("@media (max-width: 800px)\n{\n".replace("\n{\n", " {"));
    expect(css).toContain("@media (min-width: 801px) {\n  .more-launcher-tab");
  });
});

describe("launcher search and sidebar duplicates (#967)", () => {
  const admin = () => cardsFor({ isSystemAdmin: true });
  const sidebarHrefsFor = (permissions: readonly EventPermission[]) => new Set(sidebarSections(new Set(permissions)).flatMap((section) => section.items.map((item) => item.href)));

  it("filters by every typed word in the title or description, ignoring case, and never adds a card", () => {
    const cards = admin();
    expect(filterLauncherCards(cards, "")).toBe(cards);
    expect(filterLauncherCards(cards, "   ")).toBe(cards);
    const promo = filterLauncherCards(cards, "PROMO");
    expect(promo.map((card) => card.key)).toContain("promo-codes");
    // A word that only the description holds still matches, in any order.
    expect(filterLauncherCards(cards, "discounts bounded").map((card) => card.key)).toContain("promo-codes");
    expect(filterLauncherCards(cards, "zzz-no-such-tool")).toEqual([]);
    for (const card of filterLauncherCards(cards, "a")) expect(cards).toContain(card);
  });

  it("only searches destinations the viewer may open, with the cards' own permission gates", () => {
    const finance = cardsFor({ permissions: ["MANAGE_FINANCE"], clubOversight: false, clubEvent: false, clubFormsAccess: false });
    expect(launcherGroups(filterLauncherCards(finance, "promo")).flatMap((group) => group.cards.map((card) => card.key))).toEqual(["promo-codes"]);
    // Staff and Imports exist as cards but this viewer may not open them, so they are not found.
    expect(launcherGroups(filterLauncherCards(finance, "staff")).flatMap((group) => group.cards)).toEqual([]);
    expect(launcherGroups(filterLauncherCards(finance, "csv")).flatMap((group) => group.cards)).toEqual([]);
    expect(firstLauncherMatch(filterLauncherCards(finance, "csv"))).toBeNull();
  });

  it("opens the first match in the order the launcher draws, and reports the count for screen readers", () => {
    const matches = filterLauncherCards(admin(), "lodging");
    const ordered = launcherGroups(matches).flatMap((group) => group.cards);
    expect(ordered.length).toBeGreaterThan(1);
    expect(firstLauncherMatch(matches)?.key).toBe(ordered[0].key);
    expect(launcherSearchStatus("", 5)).toBe("");
    expect(launcherSearchStatus("lodging", 0)).toContain("No tool matches");
    expect(launcherSearchStatus("lodging", 1)).toMatch(/^1 match\./);
    expect(launcherSearchStatus("lodging", 3)).toMatch(/^3 matches\./);
  });

  it("leaves out cards whose destination is a sidebar item the viewer sees, and loses no destination", () => {
    const cards = admin();
    const sidebarHrefs = sidebarHrefsFor(allPermissions);
    const kept = omitSidebarDuplicates(cards, sidebarHrefs);
    const keptKeys = kept.map((card) => card.key);
    for (const key of ["event-settings", "attendee-configuration", "tags", "registration-builder", "reports", "health"]) expect(keptKeys).not.toContain(key);
    // The items moved off the sidebar stay in the launcher.
    for (const key of ["attendee-list", "imports", "staff", "promo-codes"]) expect(keptKeys).toContain(key);
    // Every allowed card is either still listed or is one click away in the sidebar.
    const sidebarPaths = new Set([...sidebarHrefs]);
    for (const card of cards.filter((entry) => entry.allowed)) {
      expect(keptKeys.includes(card.key) || sidebarPaths.has(card.href.split("?")[0])).toBe(true);
    }
    // No remaining card repeats a sidebar href.
    for (const card of kept) expect(sidebarPaths.has(card.href.split("?")[0])).toBe(false);
  });

  it("keeps a card the sidebar does not show for this viewer, and keeps everything without a sidebar (the phone sheet)", () => {
    const cards = cardsFor({ permissions: ["MANAGE_FINANCE", "VIEW_REPORTS"], clubOversight: false, clubEvent: false, clubFormsAccess: false });
    const finance = new Set(["/finance"]);
    expect(omitSidebarDuplicates(cards, finance)).toEqual(cards);
    expect(omitSidebarDuplicates(cards, undefined)).toBe(cards);
    expect(omitSidebarDuplicates(cards, new Set())).toBe(cards);
  });

  it("renders a labelled search first in the panel; the desktop popover drops sidebar duplicates and the phone sheet keeps them", () => {
    const render = (variant: "sidebar" | "tab") => renderToStaticMarkup(
      createElement(MoreLauncherPanel, { cards: admin(), sidebarHrefs: sidebarHrefsFor(allPermissions), isSystemAdmin: true, eventQuery: "?event=event_1", variant }),
    );
    const desktop = render("sidebar");
    expect(desktop).toContain('role="search"');
    expect(desktop).toContain('type="search"');
    expect(desktop).toContain("Find a tool");
    expect(desktop.indexOf('role="search"')).toBeLessThan(desktop.indexOf("more-launcher-group"));
    expect(desktop).not.toContain('data-card="event-settings"');
    expect(desktop).toContain('data-card="promo-codes"');
    const phone = render("tab");
    expect(phone).toContain('data-card="event-settings"');
    expect(phone).toContain('data-card="reports"');
  });

  it("handles Enter, Escape and the caret keys in the search box", () => {
    const source = readFileSync("components/more-launcher.tsx", "utf8");
    expect(source).toContain('event.key === "Enter"');
    expect(source).toContain("firstLauncherMatch(matched)");
    expect(source).toContain("router.push(first.href)");
    expect(source).toMatch(/event\.key === "Escape" && search !== ""[\s\S]*setSearch\(""\)/);
    expect(source).toContain('["ArrowDown", "ArrowUp", "Tab"]');
  });

  it("does not open anything on Enter with an empty search or during IME composition", () => {
    const source = readFileSync("components/more-launcher.tsx", "utf8");
    expect(source).toContain('search.trim() === "" || event.nativeEvent.isComposing');
    expect(source).toContain("aria-describedby={statusId}");
  });

  it("says so when the desktop popover has nothing left after the sidebar duplicates are removed", () => {
    const allCards = cardsFor({ permissions: ["MANAGE_FORMS"], clubOversight: false, clubEvent: false, clubFormsAccess: false });
    // MANAGE_FORMS also opens the information forms card (#1149), which the sidebar does not list; this case is about the sidebar's own item.
    const cards = allCards.filter((card) => card.key === "registration-builder");
    expect(allCards.map((card) => card.key)).toContain("information-forms");
    const markup = renderToStaticMarkup(
      createElement(MoreLauncherPanel, { cards, sidebarHrefs: sidebarHrefsFor(["MANAGE_FORMS"]), isSystemAdmin: false, eventQuery: "?event=event_1", variant: "sidebar" }),
    );
    expect(markup).toContain("Everything you can open is in the menus.");
    expect(markup).not.toContain("data-card=");
    // The phone sheet has no sidebar, so it lists the card and shows no such line.
    const phone = renderToStaticMarkup(createElement(MoreLauncherPanel, { cards, isSystemAdmin: false, eventQuery: "?event=event_1", variant: "tab" }));
    expect(phone).toContain('data-card="registration-builder"');
    expect(phone).not.toContain("Everything you can open is in the menus.");
  });

  it("drops footer links that are sidebar items on desktop by exact path, and keeps every footer link on the phone", () => {
    const links = [
      { key: "event-features", label: "Synthetic features", href: "/more/features?event=event_1" },
      { key: "event-modules", label: "Event setup and activity", href: "/more?event=event_1" },
    ];
    expect(omitSidebarFooterLinks(links, new Set(["/more/features"])).map((link) => link.key)).toEqual(["event-modules"]);
    expect(omitSidebarFooterLinks(links, new Set(["/more/featuresx"])).map((link) => link.key)).toEqual(["event-features", "event-modules"]);
    expect(omitSidebarFooterLinks(links, undefined)).toEqual(links);
    // In the panel: a viewer whose sidebar draws /more loses the matching footer link on desktop only.
    const render = (variant: "sidebar" | "tab") => renderToStaticMarkup(
      createElement(MoreLauncherPanel, { cards: admin(), sidebarHrefs: new Set(["/more"]), isSystemAdmin: false, eventQuery: "?event=event_1", variant }),
    );
    expect(render("sidebar")).not.toContain('data-footer="event-modules"');
    expect(render("tab")).toContain('data-footer="event-modules"');
  });

  it("uses the launcher only as the phone More sheet, with This event first (#1565)", () => {
    const shellSource = readFileSync("components/app-shell.tsx", "utf8");
    expect(shellSource).not.toContain("<MoreLauncher");
    expect(shellSource).not.toContain("sidebarHrefs");
    const bar = readFileSync("components/staff-phone-bar.tsx", "utf8");
    expect(bar).toContain('variant="tab"');
    expect(bar).not.toContain('variant="sidebar"');
    expect(bar).not.toContain("sidebarHrefs");
    const sections = renderToStaticMarkup(createElement(MoreLauncherPanel, {
      cards: [],
      sections: [
        { key: "this-event", label: "This event", items: [{ key: "home", label: "Event home", href: "/overview?event=event_1", current: true }] },
        { key: "areas", label: "Areas", items: [{ key: "reports", label: "Reports", href: "/admin/analytics" }] },
      ],
      isSystemAdmin: false,
      eventQuery: "?event=event_1",
      variant: "tab",
    }));
    expect(sections.indexOf("This event")).toBeGreaterThan(-1);
    expect(sections.indexOf("This event")).toBeLessThan(sections.indexOf("Areas"));
    expect(sections).toContain('aria-current="true"');
  });
});
