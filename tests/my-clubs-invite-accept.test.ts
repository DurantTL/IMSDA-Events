import { beforeEach, describe, expect, it, vi } from "vitest";

/** "My club" opened before the overview: an invited leader's invite is accepted there too. Synthetic data only. */
const mocks = vi.hoisted(() => ({
  via: "attendee" as "attendee" | "staff",
  acting: null as null | { role: string; organizationId?: string },
  accept: vi.fn(),
  listDirectedClubs: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); },
  usePathname: () => "/account/clubs",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({
  getCurrentAttendee: async () => ({ account: { id: "att-1", verifiedEmail: "leader@imsda-events.test", displayName: "Sam Sample" }, via: mocks.via, sessionId: "s1" }),
}));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({ attendeeSecondStepPending: async () => false }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ attendeeSignInRedirectPath: async () => "/sign-in", twoStepRedirectPath: async () => "/account/two-step" }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: async () => mocks.acting }));
vi.mock("@/modules/organizations/area-coordinators", () => ({ isAreaCoordinator: async () => false }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/club-imports/invites", () => ({ acceptOpenInvitesForAccount: mocks.accept }));

import ChooseClubPage from "@/app/(public)/account/(portal)/clubs/choose/page";
import MyClubsPage from "@/app/(public)/account/(portal)/clubs/page";
import { accountPortalNavItems } from "@/components/account-portal-nav";

const open = () => MyClubsPage({ searchParams: Promise.resolve({}) });

beforeEach(() => {
  mocks.via = "attendee";
  mocks.acting = null;
  mocks.accept.mockReset().mockResolvedValue([]);
  mocks.listDirectedClubs.mockReset().mockResolvedValue([]);
});

describe("My club with an open invite", () => {
  it("accepts it and loads the page again", async () => {
    mocks.accept.mockResolvedValue(["invite-1"]);
    await expect(open()).rejects.toThrow("REDIRECT /account/clubs");
    expect(mocks.accept).toHaveBeenCalledWith({ id: "att-1", verifiedEmail: "leader@imsda-events.test" });
  });

  it("shows the page when there is nothing to accept or accepting fails", async () => {
    await expect(open()).resolves.toBeTruthy();
    mocks.accept.mockRejectedValue(new Error("synthetic"));
    await expect(open()).resolves.toBeTruthy();
  });

  it("never accepts for staff viewing the account or acting as a coordinator", async () => {
    mocks.via = "staff";
    await open();
    mocks.via = "attendee";
    mocks.acting = { role: "AREA_COORDINATOR" };
    await expect(open()).rejects.toThrow("REDIRECT");
    expect(mocks.accept).not.toHaveBeenCalled();
  });

  it("leaves a person who already has a club alone", async () => {
    mocks.listDirectedClubs.mockResolvedValue([{ organizationId: "club-1", name: "Sample Club", role: "DIRECTOR" }]);
    await expect(open()).rejects.toThrow("REDIRECT /account/clubs/club-1");
    expect(mocks.accept).not.toHaveBeenCalled();
  });

  it("accepts on the club chooser too, keeping the form asked for", async () => {
    mocks.accept.mockResolvedValue(["invite-1"]);
    const to = "orders";
    await expect(ChooseClubPage({ searchParams: Promise.resolve({ to }) })).rejects.toThrow(`REDIRECT /account/clubs/choose?to=${to}`);
  });

  it("shows the My club tab while the invite is open", () => {
    const base = { hasAccount: true, directedClubCount: 0, areaCoordinator: false, actingRole: null };
    expect(accountPortalNavItems({ ...base, openClubInvite: true }).map((item) => item.label)).toContain("My club");
    expect(accountPortalNavItems(base).map((item) => item.label)).not.toContain("My club");
  });
});
