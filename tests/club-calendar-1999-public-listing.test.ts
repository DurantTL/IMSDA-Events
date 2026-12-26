import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const prisma = {
    organization: { findMany: vi.fn(), findUnique: vi.fn() },
    clubProfile: { findUnique: vi.fn() },
    clubCalendarItem: { findMany: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn() },
    clubCalendarPublicListing: { findUnique: vi.fn(), upsert: vi.fn() },
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (run: (tx: typeof prisma) => unknown) => run(prisma));
  return { prisma, writeAuditLog: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));

import { listPublicClubMeetings, readPublicListing, setClubCalendarPublicListing } from "@/modules/club-calendar/public-listing";
import { clubCalendarPublicListingSchema } from "@/modules/club-calendar/schemas";

const director = { editProfile: true };
const actor = { accountId: "account-1" };
// 11 p.m. on Jan 9 in Central time, already Jan 10 in UTC.
const now = new Date("2027-01-10T05:00:00.000Z");

const meeting = (date: string, extra: Record<string, unknown> = {}) => ({ organizationId: "club-1", title: `Meeting ${date}`, date, startTime: "18:30", endTime: "20:00", ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.organization.findMany.mockResolvedValue([{ id: "club-1" }]);
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
  mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  mocks.prisma.clubCalendarPublicListing.findUnique.mockResolvedValue(null);
  mocks.prisma.clubCalendarItem.findMany.mockResolvedValue([]);
});

describe("public meetings on the club finder (#1999)", () => {
  it("reads only clubs that are listed, have the calendar on and have the switch on", async () => {
    await listPublicClubMeetings(["club-1", "club-2"], now);
    expect(mocks.prisma.organization.findMany.mock.calls[0]![0].where).toMatchObject({
      type: "CLUB",
      isActive: true,
      id: { in: ["club-1", "club-2"] },
      clubProfile: { listPublicly: true },
      parentOrganization: { isActive: true },
      clubCalendarPublicListing: { enabled: true },
      clubOptionalFeatures: { some: { featureKey: "club-calendar" } },
    });
  });

  it("reads no items at all when no club is showing them", async () => {
    mocks.prisma.organization.findMany.mockResolvedValue([]);
    expect((await listPublicClubMeetings(["club-1"], now)).size).toBe(0);
    expect(mocks.prisma.clubCalendarItem.findMany).not.toHaveBeenCalled();
  });

  it("asks for meetings only, from today in Central time through 60 days ahead, and never for place or notes", async () => {
    await listPublicClubMeetings(["club-1"], now);
    expect(mocks.prisma.clubCalendarItem.findMany.mock.calls[0]![0]).toEqual({
      where: { organizationId: { in: ["club-1"] }, kind: "MEETING", date: { gte: "2027-01-09", lte: "2027-03-10" } },
      select: { organizationId: true, title: true, date: true, startTime: true, endTime: true },
    });
  });

  it("gives at most 6 meetings, soonest first, with only title, date and time", async () => {
    mocks.prisma.clubCalendarItem.findMany.mockResolvedValue([
      meeting("2027-02-06", { location: "Secret hall", notes: "Private" }),
      ...["2027-01-30", "2027-01-23", "2027-01-16", "2027-01-09", "2027-02-13", "2027-02-20"].map((date) => meeting(date)),
      meeting("2027-01-09", { title: "No time", startTime: null, endTime: null }),
    ]);
    // Noon on Jan 9 in Central time, so neither of that day's meetings is over yet.
    const meetings = (await listPublicClubMeetings(["club-1"], new Date("2027-01-09T18:00:00.000Z"))).get("club-1")!;
    expect(meetings.map((entry) => entry.date)).toEqual(["2027-01-09", "2027-01-09", "2027-01-16", "2027-01-23", "2027-01-30", "2027-02-06"]);
    expect(meetings[0]).toEqual({ title: "No time", date: "2027-01-09", timeLabel: "" });
    expect(meetings[1]).toEqual({ title: "Meeting 2027-01-09", date: "2027-01-09", timeLabel: "6:30 PM to 8:00 PM" });
    expect(JSON.stringify(meetings)).not.toMatch(/Secret hall|Private|location|notes/);
  });
});

describe("today's meetings (#1999)", () => {
  // 7:00 PM on Jan 9 in Central time.
  const evening = new Date("2027-01-10T01:00:00.000Z");

  it("drops one whose end, or start when it has no end, has passed, before counting to 6", async () => {
    mocks.prisma.clubCalendarItem.findMany.mockResolvedValue([
      meeting("2027-01-09", { title: "Ended", startTime: "17:00", endTime: "18:00" }),
      meeting("2027-01-09", { title: "Ends now", startTime: "18:00", endTime: "19:00" }),
      meeting("2027-01-09", { title: "Started, no end", startTime: "18:00", endTime: null }),
      meeting("2027-01-09", { title: "Still going", startTime: "18:00", endTime: "20:00" }),
      meeting("2027-01-09", { title: "Later", startTime: "19:30", endTime: null }),
      meeting("2027-01-09", { title: "All day", startTime: null, endTime: null }),
      ...["2027-01-16", "2027-01-23", "2027-01-30", "2027-02-06"].map((date) => meeting(date, { startTime: "08:00", endTime: "09:00" })),
    ]);
    const meetings = (await listPublicClubMeetings(["club-1"], evening)).get("club-1")!;
    expect(meetings.map((entry) => entry.title)).toEqual(["All day", "Still going", "Later", "Meeting 2027-01-16", "Meeting 2027-01-23", "Meeting 2027-01-30"]);
  });
});

describe("the club finder switch (#1999)", () => {
  it("is off when nothing is saved", async () => {
    mocks.prisma.clubProfile.findUnique.mockResolvedValue(null);
    expect(await readPublicListing("club-1")).toEqual({ enabled: false, listedOnFinder: false });
  });

  it("saves and audits a change, with ids only", async () => {
    await setClubCalendarPublicListing("club-1", true, director, actor);
    expect(mocks.prisma.clubCalendarPublicListing.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({
      action: "CLUB_CALENDAR_PUBLIC_LISTING_TURNED_ON",
      metadata: { organizationId: "club-1", actorAttendeeAccountId: "account-1" },
    });
    mocks.prisma.clubCalendarPublicListing.findUnique.mockResolvedValue({ enabled: true });
    await setClubCalendarPublicListing("club-1", false, director, actor);
    expect(mocks.writeAuditLog.mock.calls[1]![0].action).toBe("CLUB_CALENDAR_PUBLIC_LISTING_TURNED_OFF");
  });

  it("writes and audits nothing when it is already that way", async () => {
    await setClubCalendarPublicListing("club-1", false, director, actor);
    expect(mocks.prisma.clubCalendarPublicListing.upsert).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses anyone but the director or deputy, and a club with the calendar off", async () => {
    await expect(setClubCalendarPublicListing("club-1", true, { editProfile: false }, actor)).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    await expect(setClubCalendarPublicListing("club-1", true, director, actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(mocks.prisma.clubCalendarPublicListing.upsert).not.toHaveBeenCalled();
  });

  it("accepts only an on or off choice", () => {
    expect(clubCalendarPublicListingSchema.parse({ enabled: true })).toEqual({ enabled: true });
    expect(clubCalendarPublicListingSchema.safeParse({}).success).toBe(false);
    expect(clubCalendarPublicListingSchema.safeParse({ enabled: "yes" }).success).toBe(false);
    expect(clubCalendarPublicListingSchema.safeParse({ enabled: true, location: "x" }).success).toBe(false);
  });
});
