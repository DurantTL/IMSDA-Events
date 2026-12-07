import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/modules/site-content/hub-content", async () => ({ getPublishedHubContent: async () => (await import("@/modules/site-content/hub-content-domain")).defaultHubContent() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/account", unstable_rethrow: () => {} }));

const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  getCurrentAttendee: vi.fn(),
  staffTimedOut: vi.fn(),
}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/account-merge/staff-timeout", () => ({ isStaffSessionTimedOutForLinkedAttendee: mocks.staffTimedOut }));

import { AccountShellBar } from "@/components/account-shell-bar";
import { PublicHeaderLinks } from "@/components/public-header-links";
import { PublicHeaderSessionLinks } from "@/components/public-header-session-links";
import { accountSignOutMode, otherWorkspaceContextsForAttendee, type AccountSignOutMode } from "@/modules/access/workspace-contexts";
import { postAccountSignOut } from "@/modules/attendee-accounts/sign-out-requests";

// Synthetic data only.
const render = (props: Parameters<typeof PublicHeaderLinks>[0]) => renderToStaticMarkup(createElement(PublicHeaderLinks, props));

describe("public header links (#1009)", () => {
  it("signed out: Sign in goes to /sign-in", () => {
    const html = render({ staffSignedIn: false, attendeeSignedIn: false });
    expect(html).toContain('href="/sign-in"');
    expect(html).toContain("Sign in");
    expect(html).not.toContain('href="/login"');
    expect(html).not.toContain('href="/account/sign-in"');
    expect(html).not.toContain("Staff workspace");
    expect(html).not.toContain("My account");
  });

  it("attendee: My account, no Sign in", () => {
    const html = render({ staffSignedIn: false, attendeeSignedIn: true });
    expect(html).toContain('href="/account"');
    expect(html).toContain("My account");
    expect(html).not.toContain("Sign in");
    expect(html).not.toContain("Staff workspace");
  });

  it("staff: Staff workspace, no Sign in", () => {
    const html = render({ staffSignedIn: true, attendeeSignedIn: false });
    expect(html).toContain('href="/home"');
    expect(html).toContain("Staff workspace");
    expect(html).not.toContain("Sign in");
    expect(html).not.toContain("My account");
  });
});

describe("PublicHeaderSessionLinks (#1009)", () => {
  beforeEach(() => {
    mocks.getCurrentSession.mockReset().mockResolvedValue({ user: null });
    mocks.getCurrentAttendee.mockReset().mockResolvedValue({ account: null, via: null, sessionId: null });
    mocks.staffTimedOut.mockReset().mockResolvedValue(false);
  });
  const html = async () => renderToStaticMarkup(await PublicHeaderSessionLinks());

  it("a signed-out visitor's Sign in goes to /sign-in", async () => {
    expect(await html()).toContain('href="/sign-in"');
  });

  it("a signed-in visitor sees My account", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "acct_1" }, via: "attendee", sessionId: "s1" });
    expect(await html()).toContain("My account");
  });

  it("any failure reading the sessions renders the signed-out header", async () => {
    mocks.getCurrentSession.mockRejectedValue(new Error("database down"));
    const out = await html();
    expect(out).toContain('href="/sign-in"');
    expect(out).toContain("Sign in");
  });

  it("a linked attendee whose staff side timed out gets a Staff sign-in link (#1092)", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "acct_1" }, via: "attendee", sessionId: "s1" });
    mocks.staffTimedOut.mockResolvedValue(true);
    const out = await html();
    expect(out).toContain("My account");
    expect(out).toContain("Staff sign-in");
    expect(out).toContain('href="/sign-in?staff=1"');
  });

  it("an attendee not linked to staff, an anonymous visitor and a staff session get no Staff sign-in link (#1092)", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "acct_1" }, via: "attendee", sessionId: "s1" });
    expect(await html()).not.toContain("Staff sign-in");
    mocks.staffTimedOut.mockClear();
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    mocks.staffTimedOut.mockResolvedValue(true);
    expect(await html()).not.toContain("Staff sign-in");
    expect(mocks.staffTimedOut).not.toHaveBeenCalled();
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "u1", globalRole: null } });
    expect(await html()).not.toContain("Staff sign-in");
  });

  it("a staff session shows Staff workspace", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "u1", globalRole: null } });
    expect(await html()).toContain("Staff workspace");
  });
});

describe("account shell bar buttons (#1009)", () => {
  const render = (input: Parameters<typeof otherWorkspaceContextsForAttendee>[0], signOut: AccountSignOutMode) =>
    renderToStaticMarkup(createElement(AccountShellBar, { contexts: otherWorkspaceContextsForAttendee(input), signOut, acting: null, clubRoles: {}, areaRoleLabel: "Area Coordinator", clubCount: 0, areaCoordinator: false, help: null }));

  it("attendee with no staff session: Sign out only", () => {
    const html = render({ hasStaffSession: false, isSystemAdmin: true }, "attendee");
    expect(html).toContain("Sign out");
    expect(html).not.toContain("Staff workspace");
    expect(html).not.toContain("System management");
  });

  it("staff session: Staff workspace next to Sign out, no System management", () => {
    const html = render({ hasStaffSession: true, isSystemAdmin: false }, "both");
    expect(html).toContain('href="/home"');
    expect(html).toContain("Sign out");
    expect(html).not.toContain("System management");
  });

  it("system administrator: Staff workspace, System management and Sign out", () => {
    const html = render({ hasStaffSession: true, isSystemAdmin: true }, "both");
    expect(html).toContain('href="/home"');
    expect(html).toContain('href="/admin"');
    expect(html).toContain("System management");
    expect(html).toContain("Sign out");
  });

  it("wires the mode to the button: a staff session's Sign out ends both sessions", () => {
    expect(render({ hasStaffSession: true, isSystemAdmin: false }, "both")).toContain('data-sign-out="both"');
    expect(render({ hasStaffSession: false, isSystemAdmin: false }, "attendee")).toContain('data-sign-out="attendee"');
  });

  it("shows no Sign out when the mode is none, but keeps the staff links", () => {
    const html = render({ hasStaffSession: true, isSystemAdmin: false }, "none");
    expect(html).toContain('href="/home"');
    expect(html).not.toContain("Sign out");
  });
});

describe("what My account Sign out ends (#1009)", () => {
  it("attendee session only: ends the attendee session", () => {
    expect(accountSignOutMode({ hasAttendeeAccount: true, hasStaffSession: false, actingAsClubRole: false })).toBe("attendee");
  });

  it("attendee account reached through a staff session (via staff): ends both", () => {
    expect(accountSignOutMode({ hasAttendeeAccount: true, hasStaffSession: true, actingAsClubRole: false })).toBe("both");
  });

  it("both sessions on the browser: ends both", () => {
    expect(accountSignOutMode({ hasAttendeeAccount: true, hasStaffSession: true, actingAsClubRole: false })).toBe("both");
  });

  it("staff act-as with no attendee account: no Sign out", () => {
    expect(accountSignOutMode({ hasAttendeeAccount: false, hasStaffSession: true, actingAsClubRole: true })).toBe("none");
  });

  it("staff act-as whose email matches an attendee account: still no Sign out", () => {
    expect(accountSignOutMode({ hasAttendeeAccount: true, hasStaffSession: true, actingAsClubRole: true })).toBe("none");
  });

  it("nobody signed in: no Sign out", () => {
    expect(accountSignOutMode({ hasAttendeeAccount: false, hasStaffSession: false, actingAsClubRole: false })).toBe("none");
  });
});

describe("combined sign-out requests (#1009)", () => {
  it("attendee only: calls only the attendee endpoint", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    await postAccountSignOut(false, send);
    expect(send.mock.calls.map((call) => call[0])).toEqual(["/api/attendee/sign-out"]);
  });

  it("with a staff session: calls the attendee endpoint and the staff logout, both as POST", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    await postAccountSignOut(true, send);
    expect(send.mock.calls).toEqual([
      ["/api/attendee/sign-out", { method: "POST" }],
      ["/api/auth/logout", { method: "POST" }],
    ]);
  });

  it("a failing attendee request does not skip the staff logout", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("network")).mockResolvedValue(undefined);
    await postAccountSignOut(true, send);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
