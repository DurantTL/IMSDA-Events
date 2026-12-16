import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The club calendar's private feed for families (#1999): the pure feed text, the token handling (only a hash is stored),
 * who can make or turn off the link, and what the public address answers. Fake database, synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  prisma: {
    $transaction: vi.fn(),
    organization: { findUnique: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn() },
    clubCalendarFeedLink: { findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
    clubCalendarItem: { findMany: vi.fn() },
  },
  writeAuditLog: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/calendar/subscribe", () => ({ siteBaseUrl: () => "https://events.example.test" }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "Test Events", shortName: "Test" }) }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubCalendarFeedRateLimit: mocks.rateLimit }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));

import { buildClubCalendarIcs, conferenceLocalToUtc } from "@/modules/club-calendar/ics";
import { buildClubCalendarFeedBody, createClubCalendarFeedLink, hashFeedToken, newFeedToken, revokeClubCalendarFeedLink } from "@/modules/club-calendar/feed";
import { GET } from "@/app/(public)/club-calendar/[token]/feed.ics/route";

const branding = { productName: "Test Events", shortName: "Test" };
const now = new Date("2027-02-01T15:00:00.000Z");
const director = { editProfile: true };
const actor = { accountId: "account-1" };

const unfold = (text: string) => text.replace(/\r\n /g, "");

describe("club calendar feed text", () => {
  it("turns conference local times into the right moments across daylight saving", () => {
    expect(conferenceLocalToUtc("2027-01-15", "19:00").toISOString()).toBe("2027-01-16T01:00:00.000Z"); // CST, UTC-6
    expect(conferenceLocalToUtc("2027-07-15", "19:00").toISOString()).toBe("2027-07-16T00:00:00.000Z"); // CDT, UTC-5
    expect(conferenceLocalToUtc("2027-03-14", "09:00").toISOString()).toBe("2027-03-14T14:00:00.000Z"); // the day clocks change
  });

  it("writes timed and all-day items, escapes text, and never writes notes", () => {
    const body = unfold(buildClubCalendarIcs([
      { id: "i2", kind: "DEADLINE", title: "Forms due", date: "2027-03-01", startTime: null, endTime: null, location: null },
      { id: "i1", kind: "MEETING", title: "Weekly meeting; bring a friend, please", date: "2027-02-10", startTime: "19:00", endTime: "20:30", location: "Fellowship Hall, Room 2" },
      { id: "i3", kind: "OUTING", title: "Hike", date: "2027-02-20", startTime: "09:00", endTime: null, location: null },
    ], { clubName: "Test Pathfinders", now, branding }));
    expect(body.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(body.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(body).toContain("X-WR-CALNAME:Test Pathfinders calendar");
    expect(body).toContain("DTSTART:20270211T010000Z");
    expect(body).toContain("DTEND:20270211T023000Z");
    expect(body).toContain("SUMMARY:Weekly meeting\\; bring a friend\\, please");
    expect(body).toContain("LOCATION:Fellowship Hall\\, Room 2");
    expect(body).toContain("CATEGORIES:Meeting");
    expect(body).toContain("DTSTART;VALUE=DATE:20270301");
    expect(body).toContain("DTEND;VALUE=DATE:20270302");
    expect(body).toContain("DTEND:20270220T160000Z"); // no end time: one hour
    expect(body.indexOf("Weekly meeting")).toBeLessThan(body.indexOf("Hike"));
    expect(body).not.toMatch(/DESCRIPTION|ATTENDEE|ORGANIZER|@example/);
    expect(body).toContain("UID:i1@club-calendar");
  });
});

describe("feed link tokens", () => {
  it("makes long random tokens and hashes them for storage", () => {
    const a = newFeedToken();
    const b = newFeedToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(hashFeedToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashFeedToken(a)).not.toContain(a);
  });
});

function setupWrite({ club = { type: "CLUB", isActive: true }, feature = { id: "f1" } as { id: string } | null, existing = null as { id: string } | null } = {}) {
  mocks.prisma.$transaction.mockImplementation(async (fn: (tx: typeof mocks.prisma) => unknown) => fn(mocks.prisma));
  mocks.prisma.organization.findUnique.mockResolvedValue(club);
  mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(feature);
  mocks.prisma.clubCalendarFeedLink.findUnique.mockResolvedValue(existing);
  mocks.prisma.clubCalendarFeedLink.deleteMany.mockResolvedValue({ count: existing ? 1 : 0 });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("making and turning off the link", () => {
  it("stores only the hash, returns the address once and audits without the token", async () => {
    setupWrite();
    const result = await createClubCalendarFeedLink("club-1", director, actor);
    const token = result.url.split("/")[4]!;
    expect(result.url).toBe(`https://events.example.test/club-calendar/${token}/feed.ics`);
    expect(result.replaced).toBe(false);
    const call = mocks.prisma.clubCalendarFeedLink.upsert.mock.calls[0]![0];
    expect(call.create.tokenHash).toBe(hashFeedToken(token));
    expect(JSON.stringify(call)).not.toContain(token);
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit.action).toBe("CLUB_CALENDAR_FEED_LINK_CREATED");
    expect(JSON.stringify(audit)).not.toContain(token);
    expect(JSON.stringify(audit)).not.toContain(hashFeedToken(token));
  });

  it("replacing overwrites the hash and is audited as a replacement", async () => {
    setupWrite({ existing: { id: "link-1" } });
    const result = await createClubCalendarFeedLink("club-1", director, actor);
    expect(result.replaced).toBe(true);
    expect(mocks.writeAuditLog.mock.calls[0]![0].action).toBe("CLUB_CALENDAR_FEED_LINK_REPLACED");
  });

  it("refuses a role without the club capability, a club with the calendar off, and an inactive club", async () => {
    setupWrite();
    await expect(createClubCalendarFeedLink("club-1", { editProfile: false }, actor)).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    setupWrite({ feature: null });
    await expect(createClubCalendarFeedLink("club-1", director, actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    setupWrite({ club: { type: "CLUB", isActive: false } });
    await expect(createClubCalendarFeedLink("club-1", director, actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(mocks.prisma.clubCalendarFeedLink.upsert).not.toHaveBeenCalled();
  });

  it("turning it off deletes the row and audits once; turning off nothing audits nothing", async () => {
    setupWrite({ existing: { id: "link-1" } });
    expect(await revokeClubCalendarFeedLink("club-1", director, actor)).toEqual({ revoked: true });
    expect(mocks.writeAuditLog.mock.calls[0]![0].action).toBe("CLUB_CALENDAR_FEED_LINK_REVOKED");
    expect(mocks.prisma.clubCalendarFeedLink.deleteMany).toHaveBeenCalledWith({ where: { organizationId: "club-1" } });
    mocks.writeAuditLog.mockClear();
    setupWrite();
    expect(await revokeClubCalendarFeedLink("club-1", director, actor)).toEqual({ revoked: false });
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

describe("the public address", () => {
  const token = "A".repeat(43);

  function setupRead({ link = { organizationId: "club-1", organization: { name: "Test Pathfinders", type: "CLUB", isActive: true } } as unknown, feature = { id: "f1" } as unknown } = {}) {
    mocks.prisma.clubCalendarFeedLink.findUnique.mockResolvedValue(link);
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(feature);
    mocks.prisma.clubCalendarItem.findMany.mockResolvedValue([
      { id: "i1", kind: "MEETING", title: "Weekly meeting", date: "2027-02-10", startTime: "19:00", endTime: null, location: "Hall" },
    ]);
  }

  it("looks the link up by hash, reads only this club's items without notes, and builds the feed", async () => {
    setupRead();
    const body = await buildClubCalendarFeedBody(token, now);
    expect(body).toContain("SUMMARY:Weekly meeting");
    expect(mocks.prisma.clubCalendarFeedLink.findUnique.mock.calls[0]![0].where).toEqual({ tokenHash: hashFeedToken(token) });
    const query = mocks.prisma.clubCalendarItem.findMany.mock.calls[0]![0];
    expect(query.where.organizationId).toBe("club-1");
    expect(query.select).not.toHaveProperty("notes");
  });

  it("answers nothing for a malformed, unknown, inactive or calendar-off address", async () => {
    setupRead();
    expect(await buildClubCalendarFeedBody("short", now)).toBeNull();
    expect(mocks.prisma.clubCalendarFeedLink.findUnique).not.toHaveBeenCalled();
    setupRead({ link: null });
    expect(await buildClubCalendarFeedBody(token, now)).toBeNull();
    setupRead({ link: { organizationId: "club-1", organization: { name: "X", type: "CLUB", isActive: false } } });
    expect(await buildClubCalendarFeedBody(token, now)).toBeNull();
    setupRead({ feature: null });
    expect(await buildClubCalendarFeedBody(token, now)).toBeNull();
  });

  it("the route sends a private calendar, the same 404 for anything unknown, and 429 when limited", async () => {
    const call = (t: string) => (GET as unknown as (request: Request, context: { params: Promise<{ token: string }> }) => Promise<Response>)(
      new Request("https://events.example.test/x"), { params: Promise.resolve({ token: t }) });
    mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
    setupRead();
    const ok = await call(token);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toContain("text/calendar");
    expect(ok.headers.get("x-robots-tag")).toBe("noindex");
    expect(ok.headers.get("cache-control")).toMatch(/^private/);
    setupRead({ link: null });
    const missing = await call(token);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("Not found");
    mocks.rateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    expect((await call(token)).status).toBe(429);
  });
});
