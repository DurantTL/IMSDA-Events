import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Area Coordinator's read-only roster charts (#1704), through the real Area Coordinator club helpers, the real
 * repository and the real feature check. Only sign-in and database lookups are mocked. Synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  currentStaffActingContext: vi.fn(),
  getCurrentAttendee: vi.fn(),
  accountNeedsSecondStep: vi.fn(),
  prisma: {
    areaCoordinatorGrant: { findUnique: vi.fn() },
    organization: { findFirst: vi.fn(), findUnique: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn() },
    clubRosterMember: { findMany: vi.fn() },
    clubMeetingAttendance: { findMany: vi.fn() },
    memberHonorEntry: { findMany: vi.fn() },
    memberClassCompletion: { findMany: vi.fn() },
  },
  writeAuditLog: vi.fn(),
  notFound: vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("next/navigation", () => ({
  notFound: mocks.notFound,
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: mocks.accountNeedsSecondStep }));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({ requireAttendeeSecondStep: vi.fn() }));
vi.mock("@/modules/access/admin-roles", () => ({ resolveClubsActor: vi.fn() }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/club-rosters/home-view", () => ({ yearLabel: (year: string) => year }));
vi.mock("@/modules/club-rosters/birth-dates", () => ({
  openBirthDateOrLocked: (sealed: string) => ({ locked: false, birthDate: sealed.replace("sealed:", "") }),
}));

import AreaClubRosterChartsPage, { metadata } from "@/app/(public)/account/(portal)/area/[organizationId]/charts/page";

const params = { params: Promise.resolve({ organizationId: "club-1" }) };
const CLUB_KIND = "PATHFINDER";

/** The club is found only when the ministries asked for include its kind, as the real query does. */
function clubVisibleToKinds() {
  mocks.prisma.organization.findFirst.mockImplementation(async (args: { where: { clubKind?: { in: string[] } } }) => (args.where.clubKind?.in.includes(CLUB_KIND) ? { id: "club-1" } : null));
}

function asCoordinator(ministries: string[]) {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "account-1" }, via: "attendee", sessionId: "session-1" });
  mocks.prisma.areaCoordinatorGrant.findUnique.mockResolvedValue({ revokedAt: null, expiresAt: null, ministries });
  mocks.accountNeedsSecondStep.mockResolvedValue("OK");
}

function asStaffActing(role: "AREA_COORDINATOR" | "CLUB_DIRECTOR" | null) {
  mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
  mocks.currentStaffActingContext.mockResolvedValue(role ? { role, organizationId: "club-1", userId: "staff-1", staffSessionId: "s", actAsId: "act-1" } : null);
}

const roster = [
  { personId: "p1", attendeeType: "YOUTH", classLevel: "FRIEND", schoolGrade: "GRADE_5", sealedBirthDate: "sealed:2015-11-20", person: { firstName: "Ann", lastName: "Example" } },
  { personId: "p2", attendeeType: "YOUTH", classLevel: "RANGER", schoolGrade: "GRADE_8", sealedBirthDate: "sealed:2012-03-04", person: { firstName: "Bo", lastName: "Test" } },
];

const html = async () => renderToStaticMarkup((await AreaClubRosterChartsPage(params)) as ReactElement);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-12T12:00:00.000Z"));
  clubVisibleToKinds();
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
  mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  mocks.prisma.clubRosterMember.findMany.mockImplementation(async (args: { select: Record<string, unknown> }) => (args.select.sealedBirthDate && !args.select.attendeeType ? roster.map(({ sealedBirthDate }) => ({ sealedBirthDate })) : roster));
  mocks.prisma.clubMeetingAttendance.findMany.mockResolvedValue([]);
  mocks.prisma.memberHonorEntry.findMany.mockResolvedValue([{ personId: "p1", honorId: "h1", status: "COMPLETED", completionDate: "2026-10-05", organizationId: "club-1" }]);
  mocks.prisma.memberClassCompletion.findMany.mockResolvedValue([]);
});

describe("the Area Coordinator's roster charts", () => {
  it("is named Roster charts and kept out of search engines", () => {
    expect(metadata.title).toBe("Roster charts");
    expect(metadata.robots).toMatchObject({ index: false });
  });

  it("shows an Area Coordinator of the club's ministry the charts and age groups, and never a name, birth date or birthday", async () => {
    asCoordinator([CLUB_KIND]);
    const page = await html();
    expect(page).toContain("Members by class");
    expect(page).toContain("Members by school grade");
    expect(page).toContain("Members by type");
    expect(page).toContain("Members by age group");
    expect(page).toContain("Honors completed, by month");
    expect(page).toContain("Classes completed");
    expect(page).not.toMatch(/Ann|Example|Bo Test|2015|2012|1985/);
    expect(page).not.toMatch(/birthday/i);
    expect(page).not.toMatch(/name="month"/);
  });

  it("links back to the club and tells a coordinator the director records what is missing", async () => {
    asCoordinator([CLUB_KIND]);
    mocks.prisma.memberHonorEntry.findMany.mockResolvedValue([]);
    const page = await html();
    expect(page).toContain('href="/account/area/club-1"');
    expect(page).toContain("Back to the club");
    expect(page).toContain("No honors completed yet this club year. The club&#x27;s director records them.");
    expect(page).toContain("No classes completed yet this club year. The club&#x27;s director records them.");
  });

  it("asks only for the birth dates of the roster, as a lone column, and writes no audit entry", async () => {
    asCoordinator([CLUB_KIND]);
    await html();
    const selects = mocks.prisma.clubRosterMember.findMany.mock.calls.map(([args]) => Object.keys((args as { select: object }).select));
    expect(selects).toContainEqual(["sealedBirthDate"]);
    expect(selects.flat()).not.toContain("person");
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("is not found for an Area Coordinator of another ministry, before any roster is read", async () => {
    asCoordinator(["ADVENTURER"]);
    await expect(AreaClubRosterChartsPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.prisma.clubRosterMember.findMany).not.toHaveBeenCalled();
  });

  it("is not found when the club has not switched the feature on, and reads no roster", async () => {
    asCoordinator([CLUB_KIND]);
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    await expect(AreaClubRosterChartsPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.prisma.clubRosterMember.findMany).not.toHaveBeenCalled();
  });

  it("is not found for a club that is closed or not a club", async () => {
    asCoordinator([CLUB_KIND]);
    mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: false });
    await expect(AreaClubRosterChartsPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it.each([
    ["a club director", () => { mocks.currentStaffActingContext.mockResolvedValue(null); mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "account-2" }, via: "attendee", sessionId: "s" }); mocks.prisma.areaCoordinatorGrant.findUnique.mockResolvedValue(null); }],
    ["a deputy or registrar (no coordinator grant)", () => { mocks.currentStaffActingContext.mockResolvedValue(null); mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "account-3" }, via: "attendee", sessionId: "s" }); mocks.prisma.areaCoordinatorGrant.findUnique.mockResolvedValue({ revokedAt: new Date("2026-01-01T00:00:00Z"), expiresAt: null, ministries: [CLUB_KIND] }); }],
    ["staff with no act-as (Clubs Administrator, Youth Admin)", () => asStaffActing(null)],
    ["a system administrator acting as a club director", () => asStaffActing("CLUB_DIRECTOR")],
    ["nobody signed in", () => { mocks.currentStaffActingContext.mockResolvedValue(null); mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null }); }],
  ])("is not found for %s", async (_name, arrange) => {
    arrange();
    await expect(AreaClubRosterChartsPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.prisma.clubRosterMember.findMany).not.toHaveBeenCalled();
  });

  it("is not found for a coordinator who has not passed the second step", async () => {
    asCoordinator([CLUB_KIND]);
    mocks.accountNeedsSecondStep.mockResolvedValue("SETUP");
    await expect(AreaClubRosterChartsPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("shows a system administrator acting as an Area Coordinator the same view-only page", async () => {
    asStaffActing("AREA_COORDINATOR");
    const page = await html();
    expect(page).toContain("Members by age group");
    expect(page).not.toMatch(/birthday|Ann Example/i);
  });
});
