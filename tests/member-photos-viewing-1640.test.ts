import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rosterFindUnique: vi.fn(),
  linkFindMany: vi.fn(),
  linkCount: vi.fn(),
  attendeeFindMany: vi.fn(),
  listPermissions: vi.fn(),
  listDirectedClubs: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    clubRosterMember: { findUnique: mocks.rosterFindUnique, findMany: vi.fn(async () => []) },
    attendeeAccountPersonLink: { findMany: mocks.linkFindMany, count: mocks.linkCount },
    registrationAttendee: { findMany: mocks.attendeeFindMany },
  }),
}));
vi.mock("@/modules/access/membership-repository", () => ({ listActiveEventPermissionsForUser: mocks.listPermissions }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));

import { canViewMemberPhoto, rosterRowsOfferingPhoto } from "@/modules/profile-photos/member-photo-viewing";

const adultRow = { organizationId: "club-1", personId: "p1", attendeeType: "ADULT", reportedAge: null, status: "ACTIVE" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rosterFindUnique.mockResolvedValue(adultRow);
  mocks.linkFindMany.mockResolvedValue([]);
  mocks.linkCount.mockResolvedValue(0);
  mocks.attendeeFindMany.mockResolvedValue([]);
  mocks.listDirectedClubs.mockResolvedValue([]);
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

  it("lets the club's director see a roster photo but not another club's director or a registrar", async () => {
    mocks.listDirectedClubs.mockResolvedValue([{ organizationId: "club-1", role: "DIRECTOR" }]);
    expect(await canViewMemberPhoto({ attendeeAccountId: "dir" }, { kind: "roster", id: "m1" })).toBe(true);
    mocks.listDirectedClubs.mockResolvedValue([{ organizationId: "club-2", role: "DIRECTOR" }]);
    expect(await canViewMemberPhoto({ attendeeAccountId: "dir" }, { kind: "roster", id: "m1" })).toBe(false);
    mocks.listDirectedClubs.mockResolvedValue([{ organizationId: "club-1", role: "REGISTRAR" }]);
    expect(await canViewMemberPhoto({ attendeeAccountId: "reg" }, { kind: "roster", id: "m1" })).toBe(false);
  });

  it("never serves a roster photo for a youth row or a removed row, even to the director", async () => {
    mocks.listDirectedClubs.mockResolvedValue([{ organizationId: "club-1", role: "DIRECTOR" }]);
    mocks.rosterFindUnique.mockResolvedValue({ ...adultRow, attendeeType: "YOUTH" });
    expect(await canViewMemberPhoto({ attendeeAccountId: "dir" }, { kind: "roster", id: "m1" })).toBe(false);
    mocks.rosterFindUnique.mockResolvedValue({ ...adultRow, status: "REMOVED" });
    expect(await canViewMemberPhoto({ attendeeAccountId: "dir" }, { kind: "roster", id: "m1" })).toBe(false);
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
