import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ pathname: "/account" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => mocks.pathname }));

import { AccountShellBar } from "@/components/account-shell-bar";
import { accountShellModel, accountShellSection } from "@/components/account-shell-model";

/** The account shell's top bar (three headers instead of seven, Dec 7, 2026): family, club and coordinator pages. Synthetic names only. */
const read = (file: string) => readFileSync(file, "utf8");

describe("accountShellSection", () => {
  it.each([
    ["/account", "family"],
    ["/account/registrations", "family"],
    ["/account/profile", "family"],
    ["/account/clubs", "family"],
    ["/account/clubs/choose", "family"],
    ["/account/area/health", "family"],
    ["/account/clubs/club-1", "club"],
    ["/account/clubs/club-1/roster", "club"],
    ["/account/area-clubs/overview", "area"],
    ["/account/area-clubs/clubs", "area"],
    ["/account/area/club-1/reports/2026-09", "area"],
    ["/account/waitlists", "area"],
  ])("%s is the %s section", (pathname, section) => {
    expect(accountShellSection(pathname).section).toBe(section);
  });
});

describe("accountShellModel", () => {
  const base = { identity: "Casey Sample", acting: null, clubRoles: { "club-1": "Club director" }, areaRoleLabel: "Area Coordinator", clubCount: 2, areaCoordinator: true };

  it("names the part of the account and the person's role there", () => {
    expect(accountShellModel({ ...base, pathname: "/account" })).toMatchObject({ subtitle: "My account", name: "Casey Sample", role: null, showWorkspaceMenu: false, showWorkspaceLinks: true, showSwitchClub: false });
    expect(accountShellModel({ ...base, pathname: "/account/clubs/club-1/records" })).toMatchObject({ subtitle: "Club portal", role: "Club director", showWorkspaceMenu: true, showWorkspaceLinks: false, showSwitchClub: true });
    expect(accountShellModel({ ...base, pathname: "/account/area-clubs/overview" })).toMatchObject({ subtitle: "Club coordination", role: "Area Coordinator", showWorkspaceMenu: true, showSwitchClub: false });
  });

  it("shows the area section and role only to an Area Coordinator; anyone else gets the family bar", () => {
    const other = accountShellModel({ ...base, areaCoordinator: false, pathname: "/account/area-clubs/overview" });
    expect(other).toMatchObject({ section: "family", subtitle: "My account", role: null, showWorkspaceMenu: false, showWorkspaceLinks: true });
    expect(accountShellModel({ ...base, areaCoordinator: false, pathname: "/account/waitlists" }).section).toBe("family");
    expect(accountShellModel({ ...base, areaCoordinator: false, acting: { role: "AREA_COORDINATOR" }, pathname: "/account/area-clubs/overview" }).section).toBe("area");
  });

  it("never reads a staff act-as as a real grant, and shows no name", () => {
    const acting = (role: string | null, pathname: string) => accountShellModel({ ...base, pathname, acting: { role } });
    expect(acting("CLUB_DIRECTOR", "/account/clubs/club-1")).toMatchObject({ name: null, role: null, actingLabel: "Acting as club director", showSwitchClub: false });
    expect(acting("AREA_COORDINATOR", "/account/area-clubs/overview").actingLabel).toBe("Acting as Area Coordinator");
    expect(acting("CLUB_DIRECTOR", "/account/area-clubs/overview").actingLabel).toBe("Acting as club director");
    expect(acting("OTHER", "/account/area-clubs/overview").actingLabel).toBe("Staff act-as");
    expect(acting("CLUB_DIRECTOR", "/account").name).toBeNull();
    expect(acting("CLUB_DIRECTOR", "/account").actingLabel).toBeNull();
  });
});

describe("AccountShellBar", () => {
  const render = (pathname: string) => {
    mocks.pathname = pathname;
    return renderToStaticMarkup(createElement(AccountShellBar, {
      identity: "Casey Sample", acting: null, clubRoles: {}, areaRoleLabel: "Area Coordinator", clubCount: 1, areaCoordinator: true, contexts: [], signOut: "attendee",
      help: createElement("button", { type: "button" }, "Help"),
    }));
  };

  it("is the shared top bar: one banner, the logo with the section name, the name, Help and Sign out in screen order", () => {
    const html = render("/account");
    expect(html.startsWith('<header class="')).toBe(true);
    expect(html).toContain('data-shared-top-bar=""');
    expect(html).toContain('data-shell=""');
    expect(html).toContain("My account, calendar");
    const at = (needle: string) => html.indexOf(needle);
    expect(at("Skip to main content")).toBeLessThan(at("<small>My account</small>"));
    expect(at("<small>My account</small>")).toBeLessThan(at("Casey Sample"));
    expect(at("Casey Sample")).toBeLessThan(at(">Help<"));
    expect(at(">Help<")).toBeLessThan(at("<span>Menu</span>"));
    expect(at("<span>Menu</span>")).toBeLessThan(at("Sign out"));
  });

  it("pushes the right-hand group to the far right when the bar has no tabs, and keeps a 44px Dismiss target", () => {
    expect(read("components/shared-top-bar.module.css")).toMatch(/\.brand \+ \.help \{ margin-left: auto; \}/);
    expect(read("components/account-shell-bar.module.css")).toMatch(/icon-button\) \{ width: 44px; height: 44px;/);
  });

  it("says Help, never Forms help, and has no tab links of its own (the tab row is under the band)", () => {
    const html = render("/account/clubs/club-1");
    expect(html).toContain("Help");
    expect(html).not.toContain("Forms help");
    expect(html).not.toContain('aria-label="Explore"');
  });
});

describe("the account shell look", () => {
  it("uses the gold accent for every tab row the account shell draws", () => {
    const css = read("components/club-portal-nav.module.css");
    expect(css).not.toMatch(/border-bottom(-color)?: (3px solid )?var\(--imsda-purple\)/);
    expect(read("components/dashboard-tabs.module.css")).toContain("border-bottom-color: var(--imsda-gold)");
  });

  it("shows the announcements strip under the bar on every account page, from the one loader and the one dismissal", () => {
    const layout = read("app/(public)/account/(portal)/layout.tsx");
    expect(layout.indexOf("<AccountShellBar")).toBeLessThan(layout.indexOf("<AccountAnnouncementBanner"));
    expect(layout.indexOf("<AccountAnnouncementBanner")).toBeLessThan(layout.indexOf("<AccountContent>"));
    expect(layout).toContain("listAccountBannerAnnouncements(chromeAccount, directed)");
    expect(layout).toContain("className={shellStyles.strip}");
  });
});
