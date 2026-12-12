import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ pathname: "/account/clubs/club-1" }));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.pathname, useSearchParams: () => new URLSearchParams() }));

import { ClubPortalNav } from "@/components/club-portal-nav";
import { clubPortalNavItems, clubReporterNavItems, clubShellNavigation, flattenNavItems } from "@/modules/club-rosters/portal-nav";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

/** The club shell navigation (#1319): one flat row in a fixed order, derived from the existing capability lists. Synthetic ids only. */

const base = "/account/clubs/club-1";
type Role = Parameters<typeof clubCapabilities>[0];
const roles = ["DIRECTOR", "DEPUTY", "REGISTRAR", "REPORTER"] as const satisfies readonly Role[];
const shell = (role: Role) => {
  const capabilities = clubCapabilities(role);
  // The layout's own choice: a reporter has no roster, so the reporter list; everyone else the full list.
  const source = capabilities.roster ? clubPortalNavItems({ base, role, capabilities }) : clubReporterNavItems({ base, capabilities });
  return { source, items: clubShellNavigation(source) };
};
const labels = (items: { label: string }[]) => items.map((item) => item.label);
const path = (href: string) => href.replace(base, "") || "/";

describe("club shell navigation order (#1319)", () => {
  it.each(["DIRECTOR", "DEPUTY"] as const)("gives a %s every section in one flat order, Records included", (role) => {
    expect(labels(shell(role).items)).toEqual(["Home", "Roster", "Events", "Records", "Orders", "Club settings"]);
  });

  it("gives a registrar no Forms, Health, Monthly Records or Club settings", () => {
    expect(labels(shell("REGISTRAR").items)).toEqual(["Home", "Roster", "Events", "Orders"]);
  });

  it("gives a reporter Home and Monthly Records only, with no roster, events or forms", () => {
    expect(labels(shell("REPORTER").items)).toEqual(["Home", "Monthly Records"]);
  });

  it.each(roles)("keeps exactly the %s's destinations, none added, none lost, none repeated", (role) => {
    const { source, items } = shell(role);
    expect(flattenNavItems(items).map((item) => item.href).sort()).toEqual(flattenNavItems(source).map((item) => item.href).sort());
    expect(new Set(flattenNavItems(items).map((item) => item.href)).size).toBe(flattenNavItems(source).length);
    // The items themselves pass through untouched (active-state matching fields included).
    for (const item of items) expect(source).toContain(item);
  });

  it("matches the destinations each role had before the flat row", () => {
    const all = ["/", "/roster", "/forms", "/events", "/honors", "/class-tracking", "/records", "/orders", "/health", "/club-info"].sort();
    for (const role of ["DIRECTOR", "DEPUTY"] as const) expect(flattenNavItems(shell(role).items).map((i) => path(i.href)).sort()).toEqual(all);
    expect(flattenNavItems(shell("REGISTRAR").items).map((i) => path(i.href)).sort()).toEqual(["/", "/roster", "/events", "/honors", "/class-tracking", "/orders"].sort());
    expect(shell("REPORTER").items.map((i) => path(i.href))).toEqual(["/", "/records"]);
  });

  it("never lists a platform or staff destination", () => {
    for (const role of roles) {
      for (const item of shell(role).items) {
        expect(item.href.startsWith(base)).toBe(true);
        expect(item.href).not.toMatch(/\/(admin|overview|system|staff)(\/|$)/);
      }
    }
  });

  it("keeps the capability rules that guard the pages unchanged: a registrar still cannot manage the team or profile", () => {
    const registrar = clubCapabilities("REGISTRAR");
    expect(registrar.roster).toBe(true);
    expect(registrar.manageTeam).toBe(false);
    expect(registrar.editProfile).toBe(false);
    const reporter = clubCapabilities("REPORTER");
    expect(reporter.roster).toBe(false);
    expect(reporter.submitReports).toBe(true);
  });

  it("puts unknown future destinations at the end, in their original order, instead of dropping them", () => {
    const items = clubShellNavigation([
      { href: `${base}/zebra`, label: "Zebra" },
      { href: `${base}/orders`, label: "Orders" },
      { href: `${base}/aardvark`, label: "Aardvark" },
      { href: base, label: "Home" },
    ]);
    expect(labels(items)).toEqual(["Home", "Orders", "Zebra", "Aardvark"]);
  });

  it("does not mutate the list it was given", () => {
    const source = [{ href: `${base}/honors`, label: "Honors" }, { href: base, label: "Home" }];
    clubShellNavigation(source);
    expect(labels(source)).toEqual(["Honors", "Home"]);
  });
});

describe("the club shell navigation bar (#1319)", () => {
  const { items } = shell("DIRECTOR");
  const render = (pathname: string, list = items) => {
    mocks.pathname = pathname;
    return renderToStaticMarkup(createElement(ClubPortalNav, { items: list }));
  };
  // Exactly one "page" is visible: a tab with a pill row says "true" (the current section) and its pill carries the "page".
  const currentLabels = (html: string) => [...html.matchAll(/<a [^>]*aria-current="(?:page|true)"[^>]*>([^<]+)</g)].map((m) => m[1]);
  const pageLabels = (html: string) => [...html.matchAll(/<a [^>]*aria-current="page"[^>]*>([^<]+)</g)].map((m) => m[1]);

  it("renders every tab as a link in order, with no More control on the strip", () => {
    const html = render(base);
    const links = [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]+)</g)].map((m) => m[2]);
    expect(links).toEqual(labels(items));
    // The one button is the menu line's (#1641); the phone bar and its More are only drawn for club pages (`phoneBar`).
    expect([...html.matchAll(/<button/g)]).toHaveLength(1);
    expect(html).toContain('aria-label="Menu, now on Home"');
    expect(html).not.toMatch(/More/);
  });

  // The strip's lit tab first, then the lit pill in the row under it (a tab with one visible pill has no row).
  it("marks the current tab, and its pill in the row under it", () => {
    expect(currentLabels(render(`${base}/roster`))).toEqual(["Roster", "Roster"]);
    expect(pageLabels(render(`${base}/roster`))).toEqual(["Roster"]);
    expect(currentLabels(render(base))).toEqual(["Home"]);
  });

  it("lights Records on Monthly Records, Forms and Health, and Club settings directly, with no name stacked anywhere else", () => {
    expect(currentLabels(render(`${base}/records`))).toEqual(["Records", "Monthly Records"]);
    expect(currentLabels(render(`${base}/forms`))).toEqual(["Records", "Forms"]);
    expect(currentLabels(render(`${base}/health`))).toEqual(["Records", "Health"]);
    expect(currentLabels(render(`${base}/club-info`))).toEqual(["Club settings"]);
    expect(render(`${base}/records`)).not.toContain("current page");
  });

  it("keeps child pages lit on their parent tab and pill", () => {
    expect(currentLabels(render(`${base}/exports/honors`))).toEqual(["Roster", "Honors"]);
    expect(currentLabels(render(`${base}/exports/class-tracking`))).toEqual(["Roster", "Class tracking"]);
    expect(currentLabels(render(`${base}/reports/2026-10`))).toEqual(["Records", "Monthly Records"]);
    expect(currentLabels(render(`${base}/events/event-1`))).toEqual(["Events"]);
  });

  it("shows a reporter's two tabs, and a registrar no director-only tab", () => {
    expect(currentLabels(render(`${base}/records`, shell("REPORTER").items))).toEqual(["Monthly Records"]);
    const registrar = render(base, shell("REGISTRAR").items);
    for (const hidden of ["Forms", "Health", "Monthly Records", "Records", "Club settings"]) expect(registrar).not.toContain(`>${hidden}<`);
  });
});
