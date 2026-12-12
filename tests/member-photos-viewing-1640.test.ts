import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rosterFindUnique: vi.fn(),
  linkFindMany: vi.fn(),
  linkCount: vi.fn(),
  attendeeFindMany: vi.fn(),
  listPermissions: vi.fn(),
  rosterAccess: vi.fn(),
  switchOn: true,
  memberFindMany: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    clubRosterMember: { findUnique: mocks.rosterFindUnique, findMany: mocks.memberFindMany },
    platformSettings: { findUnique: vi.fn(async () => ({ clubMemberPhotosEnabled: mocks.switchOn })) },
    attendeeAccountPersonLink: { findMany: mocks.linkFindMany, count: mocks.linkCount },
    registrationAttendee: { findMany: mocks.attendeeFindMany },
  }),
}));
vi.mock("@/modules/access/membership-repository", () => ({ listActiveEventPermissionsForUser: mocks.listPermissions }));
vi.mock("@/modules/club-rosters/access", () => ({ getRosterAccessState: mocks.rosterAccess }));

import { canViewMemberPhoto, memberPhotoThumbUrlsByPerson, rosterRowsOfferingPhoto } from "@/modules/profile-photos/member-photo-viewing";

const adultRow = { organizationId: "club-1", personId: "p1", attendeeType: "ADULT", reportedAge: null, status: "ACTIVE", removedAt: null };
const open = (actor: Record<string, unknown>, manageTeam = true) => ({ state: "OPEN", club: {}, capabilities: { manageTeam }, actor });
const asDirector = (accountId = "dir") => open({ kind: "ATTENDEE", accountId, sessionId: "s" });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rosterFindUnique.mockResolvedValue(adultRow);
  mocks.linkFindMany.mockResolvedValue([]);
  mocks.linkCount.mockResolvedValue(0);
  mocks.attendeeFindMany.mockResolvedValue([]);
  mocks.switchOn = true;
  mocks.memberFindMany.mockResolvedValue([]);
  mocks.rosterAccess.mockResolvedValue({ state: "NOT_FOUND" });
});

describe("who may view an adult's photo (#1640)", () => {
  it("lets an account see its own photo", async () => {
    expect(await canViewMemberPhoto({ attendeeAccountId: "a1" }, { kind: "account", id: "a1" })).toBe(true);
  });

  it("refuses another attendee account", async () => {
    expect(await canViewMemberPhoto({ attendeeAccountId: "a2" }, { kind: "account", id: "a1" })).toBe(false);
  });

  it("lets a system administrator see any photo", async () => {
    expect(await canViewMemberPhoto({ staff: { id: "s1", globalRole: "SYSTEM_ADMIN" } }, { kind: "account", id: "a1" })).toBe(true);
  });

  it("lets check-in staff see a person registered for their event", async () => {
    mocks.linkFindMany.mockResolvedValue([{ personId: "p1" }]);
    mocks.attendeeFindMany.mockResolvedValue([{ eventId: "e1" }]);
    mocks.listPermissions.mockResolvedValue(new Map([["e1", ["MANAGE_CHECK_IN"]]]));
    expect(await canViewMemberPhoto({ staff: { id: "s1" } }, { kind: "account", id: "a1" })).toBe(true);
  });

  it("refuses staff with no people-seeing permission, or no shared event", async () => {
    mocks.linkFindMany.mockResolvedValue([{ personId: "p1" }]);
    mocks.attendeeFindMany.mockResolvedValue([{ eventId: "e1" }]);
    mocks.listPermissions.mockResolvedValue(new Map([["e1", ["VIEW_REPORTS"]]]));
    expect(await canViewMemberPhoto({ staff: { id: "s1" } }, { kind: "account", id: "a1" })).toBe(false);
    mocks.attendeeFindMany.mockResolvedValue([]);
    expect(await canViewMemberPhoto({ staff: { id: "s1" } }, { kind: "account", id: "a1" })).toBe(false);
  });

  it("lets the club's open-roster director see a roster photo, but not a registrar, another club's director or a locked roster", async () => {
    mocks.rosterAccess.mockResolvedValue(asDirector());
    expect(await canViewMemberPhoto({ attendeeAccountId: "dir" }, { kind: "roster", id: "m1" })).toBe(true);
    mocks.rosterAccess.mockResolvedValue(asDirector("someone-else"));
    expect(await canViewMemberPhoto({ attendeeAccountId: "dir" }, { kind: "roster", id: "m1" })).toBe(false);
    mocks.rosterAccess.mockResolvedValue(open({ kind: "ATTENDEE", accountId: "reg", sessionId: "s" }, false));
    expect(await canViewMemberPhoto({ attendeeAccountId: "reg" }, { kind: "roster", id: "m1" })).toBe(false);
    for (const state of ["MFA_UNLOCK", "MFA_SETUP", "NOT_FOUND", "SECOND_STEP_REQUIRED"]) {
      mocks.rosterAccess.mockResolvedValue({ state });
      expect(await canViewMemberPhoto({ attendeeAccountId: "dir" }, { kind: "roster", id: "m1" })).toBe(false);
    }
  });

  it("lets a staff member acting as that club's director see a roster photo, not an act-as of another user", async () => {
    mocks.rosterAccess.mockResolvedValue(open({ kind: "STAFF_ACTING", userId: "s1", staffSessionId: "x", actAsId: "y", organizationId: "club-1" }));
    expect(await canViewMemberPhoto({ staff: { id: "s1" } }, { kind: "roster", id: "m1" })).toBe(true);
    expect(await canViewMemberPhoto({ staff: { id: "s2" } }, { kind: "roster", id: "m1" })).toBe(false);
  });

  it("lets the person's own linked account see the director-added photo", async () => {
    mocks.linkCount.mockResolvedValue(1);
    expect(await canViewMemberPhoto({ attendeeAccountId: "acct" }, { kind: "roster", id: "m1" })).toBe(true);
  });

  it("never serves a roster photo for a youth, underage, under-18, inactive or removed row, to anyone", async () => {
    mocks.rosterAccess.mockResolvedValue(asDirector());
    mocks.linkCount.mockResolvedValue(1);
    mocks.linkFindMany.mockResolvedValue([{ personId: "p1" }]);
    mocks.attendeeFindMany.mockResolvedValue([{ eventId: "e1" }]);
    mocks.listPermissions.mockResolvedValue(new Map([["e1", ["MANAGE_CHECK_IN"]]]));
    const rows = [
      { ...adultRow, attendeeType: "YOUTH" },
      { ...adultRow, attendeeType: "UNDERAGE" },
      { ...adultRow, reportedAge: 15 },
      { ...adultRow, status: "INACTIVE" },
      { ...adultRow, status: "REMOVED" },
      { ...adultRow, removedAt: new Date() },
    ];
    const viewers = [
      { attendeeAccountId: "dir" },
      { staff: { id: "s1", globalRole: "SYSTEM_ADMIN" as const } },
      { staff: { id: "s1" } },
    ];
    for (const row of rows) {
      mocks.rosterFindUnique.mockResolvedValue(row);
      for (const viewer of viewers) expect(await canViewMemberPhoto(viewer, { kind: "roster", id: "m1" })).toBe(false);
    }
  });

  it("hides director-added photos while the switch is off, from everyone", async () => {
    mocks.rosterAccess.mockResolvedValue(asDirector());
    mocks.linkCount.mockResolvedValue(1);
    mocks.switchOn = false;
    expect(await canViewMemberPhoto({ attendeeAccountId: "dir" }, { kind: "roster", id: "m1" })).toBe(false);
    expect(await canViewMemberPhoto({ staff: { id: "s1", globalRole: "SYSTEM_ADMIN" } }, { kind: "roster", id: "m1" })).toBe(false);
  });

  it("lets check-in staff see an adult roster photo through the registered person, but not without permission", async () => {
    mocks.attendeeFindMany.mockResolvedValue([{ eventId: "e1" }]);
    mocks.listPermissions.mockResolvedValue(new Map([["e1", ["MANAGE_CHECK_IN"]]]));
    expect(await canViewMemberPhoto({ staff: { id: "s1" } }, { kind: "roster", id: "m1" })).toBe(true);
    mocks.listPermissions.mockResolvedValue(new Map([["e1", ["VIEW_REPORTS"]]]));
    expect(await canViewMemberPhoto({ staff: { id: "s1" } }, { kind: "roster", id: "m1" })).toBe(false);
  });

  it("refuses an anonymous viewer", async () => {
    expect(await canViewMemberPhoto({}, { kind: "roster", id: "m1" })).toBe(false);
  });
});

describe("which roster rows offer the photo action (#1640)", () => {
  const members = [
    { id: "adult", attendeeType: "ADULT", status: "ACTIVE", personId: "p1" },
    { id: "staff-acct", attendeeType: "STAFF", status: "ACTIVE", personId: "p2" },
    { id: "youth", attendeeType: "YOUTH", status: "ACTIVE", personId: "p3" },
    { id: "underage", attendeeType: "UNDERAGE", status: "ACTIVE", personId: "p4" },
    { id: "inactive", attendeeType: "ADULT", status: "INACTIVE", personId: "p5" },
  ];

  it("offers nothing while the switch is off", async () => {
    expect(await rosterRowsOfferingPhoto(members, false)).toEqual([]);
  });

  it("offers only active adults with no account, never youth or underage", async () => {
    mocks.linkFindMany.mockResolvedValue([{ personId: "p2" }]);
    expect(await rosterRowsOfferingPhoto(members, true)).toEqual(["adult"]);
  });
});

describe("the check-in photo map (#1640)", () => {
  it("leaves out a person who has an active youth roster row, even when their account has a photo", async () => {
    mocks.linkFindMany.mockResolvedValue([{ personId: "p1", accountId: "a1", account: { memberProfilePhoto: { uploadedAt: new Date(5) } } }]);
    mocks.memberFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ personId: "p1", attendeeType: "YOUTH", reportedAge: null }]);
    expect((await memberPhotoThumbUrlsByPerson(["p1"])).size).toBe(0);
    mocks.memberFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ personId: "p1", attendeeType: "ADULT", reportedAge: null }]);
    expect((await memberPhotoThumbUrlsByPerson(["p1"])).get("p1")).toContain("/api/member-photos/account/a1");
  });

  it("leaves out director-added photos while the switch is off", async () => {
    mocks.switchOn = false;
    mocks.memberFindMany.mockResolvedValue([{ personId: "p1", attendeeType: "ADULT", reportedAge: null }]);
    expect((await memberPhotoThumbUrlsByPerson(["p1"])).size).toBe(0);
  });
});
