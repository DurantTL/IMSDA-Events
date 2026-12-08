import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ pathname: "/account/clubs/club-1" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => mocks.pathname }));

import { AccountShellBar } from "@/components/account-shell-bar";
import { AccountWorkspaceMenuProvider } from "@/components/account-workspace-menu-context";
import { clubBannerYearLabel } from "@/components/club-banner-year";

/** The account shell's top bar on a club page (#1165, #442) and the banner's year. Synthetic names only. */

const base = {
  identity: "Sample Director",
  acting: null,
  clubRoles: { "club-1": "Club director" },
  areaRoleLabel: "Area Coordinator",
  clubCount: 1,
  areaCoordinator: true,
  contexts: [],
  signOut: "attendee" as const,
  help: createElement("button", { type: "button" }, "Help"),
};
const html = (over: Partial<Parameters<typeof AccountShellBar>[0]> = {}, pathname = "/account/clubs/club-1") => {
  mocks.pathname = pathname;
  return renderToStaticMarkup(createElement(AccountShellBar, { ...base, ...over }));
};

describe("club portal bar identity (#1165, #442)", () => {
  it("shows the club portal name, the person and role, Help and Sign out for a signed-in director of one club, with no Switch club", () => {
    const out = html();
    expect(out).toContain("Club portal");
    expect(out).toContain("Sample Director");
    expect(out).toContain("Club director");
    expect(out).toContain("Help");
    expect(out).not.toContain("Switch club");
    expect(out).toContain("Sign out");
  });

  it.each([[0], [1]])("offers no Switch club with %s clubs", (clubCount) => {
    expect(html({ clubCount })).not.toContain("Switch club");
  });

  it("offers Switch club, to the existing clubs list, with more than one club", () => {
    expect(html({ clubCount: 2 })).toContain('href="/account/clubs"');
    expect(html({ clubCount: 2 })).toContain("Switch club");
  });

  it("shows no attendee identity or Switch club while a staff act-as is active, and says so", () => {
    const out = html({ identity: undefined, acting: { role: "CLUB_DIRECTOR" }, clubCount: 3, signOut: "none" });
    expect(out).toContain("Acting as club director");
    expect(out).not.toContain("Sample Director");
    expect(out).not.toContain("Switch club");
    expect(out).not.toContain("Sign out");
  });

  it("hides the attendee identity and Switch club while this session's second step is pending", () => {
    const out = html({ identity: undefined, clubCount: 3 });
    expect(out).not.toContain("Sample Director");
    expect(out).not.toContain("Switch club");
    expect(out).not.toContain("Acting as");
  });

  it("renders the Your account drop-down inside the bar's header from the layout's list, on club pages only (#1555)", () => {
    const items = [{ href: "/account/registrations", label: "My registrations" }, { href: "/account/clubs", label: "My club", matchChildren: true }];
    const withMenu = (pathname: string) => {
      mocks.pathname = pathname;
      return renderToStaticMarkup(createElement(AccountWorkspaceMenuProvider as ComponentType<{ items: typeof items }>, { items }, createElement(AccountShellBar, base)));
    };
    const out = withMenu("/account/clubs/club-1");
    const header = out.slice(out.indexOf("<header"), out.indexOf("</header>"));
    expect(header).toContain("Your account");
    expect(header).toContain('href="/account/registrations"');
    expect(withMenu("/account/registrations")).not.toContain("Your account");
    expect(html({}, "/account/registrations")).not.toContain("Your account");
  });

  it("never links to a staff or system destination on a club page", () => {
    for (const over of [{}, { clubCount: 2 }, { acting: { role: "CLUB_DIRECTOR" } }, { identity: undefined }]) {
      expect(html(over)).not.toMatch(/href="\/(admin|overview|system|staff|home)/);
    }
  });
});

describe("club banner year (#1165)", () => {
  const now = new Date("2026-10-24T12:00:00Z");

  it("shows the current club year when there is no year, or an unknown one", () => {
    expect(clubBannerYearLabel(null, now)).toEqual({ label: "Current club year", value: "2026–27" });
    expect(clubBannerYearLabel("2019-20", now)).toEqual({ label: "Current club year", value: "2026–27" });
    expect(clubBannerYearLabel("2026-27", now).label).toBe("Current club year");
  });

  it("shows the previous year as viewed and read-only", () => {
    expect(clubBannerYearLabel("2025-26", now)).toEqual({ label: "Viewing", value: "2025–26 (read-only)" });
  });

  it("shows next year as next year, read-only", () => {
    expect(clubBannerYearLabel("2027-28", now)).toEqual({ label: "Next club year", value: "2027–28 (read-only)" });
  });
});
