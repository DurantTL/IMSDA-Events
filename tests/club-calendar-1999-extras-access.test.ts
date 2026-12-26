import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club calendar extras (#1999) through the real club access check and the real repository: repeating meetings (add, change
 * and delete one or the rest of a series), the family reminder switch, and the registered events on the agenda, for the
 * director, deputy, registrar, reporter, another club's director, an Area Coordinator and staff. Synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  currentStaffActingContext: vi.fn(),
  getCurrentAttendee: vi.fn(),
  listDirectedClubs: vi.fn(),
  accountNeedsSecondStep: vi.fn(),
  rateLimit: vi.fn(),
  listPublicCalendarItems: vi.fn(),
  publishedClubForm: vi.fn(),
  clubFormProblem: vi.fn(),
  prisma: {
    $transaction: vi.fn(),
    organization: { findUnique: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn() },
    clubCalendarItem: { findMany: vi.fn(), create: vi.fn(), createManyAndReturn: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn(), deleteMany: vi.fn() },
    clubCalendarReminderSetting: { findUnique: vi.fn(), upsert: vi.fn() },
    clubCalendarFeedLink: { findUnique: vi.fn(async () => null) },
    clubCalendarPublicListing: { findUnique: vi.fn(async () => null) },
    clubProfile: { findUnique: vi.fn(async () => null) },
    event: { findMany: vi.fn() },
  },
  writeAuditLog: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`); }),
  notFound: vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  notFound: mocks.notFound,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: mocks.accountNeedsSecondStep }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ twoStepRedirectPath: vi.fn(async () => "/account/two-step") }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubCalendarRateLimit: mocks.rateLimit }));
vi.mock("@/modules/club-registrations/repository", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/modules/club-registrations/repository")>()), publishedClubForm: mocks.publishedClubForm }));
vi.mock("@/modules/club-registrations/domain", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/modules/club-registrations/domain")>()), clubFormProblem: mocks.clubFormProblem }));
vi.mock("@/modules/calendar/repository", () => ({ listPublicCalendarItems: mocks.listPublicCalendarItems }));

import ClubCalendarPage from "@/app/(public)/account/(portal)/clubs/[organizationId]/calendar/page";
import { POST } from "@/app/api/attendee/clubs/[organizationId]/calendar/route";
import { DELETE, PATCH } from "@/app/api/attendee/clubs/[organizationId]/calendar/[itemId]/route";
import { PUT } from "@/app/api/attendee/clubs/[organizationId]/calendar/reminders/route";

type Role = "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
const params = { params: Promise.resolve({ organizationId: "club-1" }), searchParams: Promise.resolve({} as { month?: string }) };
const itemParams = { params: Promise.resolve({ organizationId: "club-1", itemId: "item-1" }) };
const orgParams = { params: Promise.resolve({ organizationId: "club-1" }) };
const url = "https://events.imsda.test/api/attendee/clubs/club-1/calendar";
const json = (method: string, body: unknown, path = "") => new Request(`${url}${path}`, {
  method,
  headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
  body: method === "DELETE" ? undefined : JSON.stringify(body),
});
const meeting = { kind: "MEETING", title: "Weekly meeting", date: "2027-03-02", startTime: "18:30", endTime: "20:00", location: "Fellowship hall", notes: "Private note" };
const repeating = { ...meeting, repeat: { frequency: "WEEKLY", until: "2027-03-23" } };

function signedInAs(role: Role | null, clubId = "club-1") {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "account-1" }, via: "attendee", sessionId: "session-1" });
  mocks.listDirectedClubs.mockResolvedValue(role ? [{ organizationId: clubId, name: "Test Pathfinders", role, sponsoringChurch: null }] : []);
  mocks.accountNeedsSecondStep.mockResolvedValue("OK");
}

function actingAsDirector(organizationId = "club-1") {
  mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId, userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true, name: "Test Pathfinders", parentOrganization: null });
}

const attempts: Array<[string, () => Promise<Response>]> = [
  ["add a repeating meeting", () => POST(json("POST", repeating), orgParams)],
  ["change the rest of a series", () => PATCH(json("PATCH", { ...meeting, title: "Renamed meeting", scope: "following" }, "/item-1"), itemParams)],
  ["delete the rest of a series", () => DELETE(json("DELETE", {}, "/item-1?scope=following"), itemParams)],
  ["turn on family reminders", () => PUT(json("PUT", { enabled: true, daysBefore: 2, includeFamilies: true }, "/reminders"), orgParams)],
];

const nothingWritten = () => {
  expect(mocks.prisma.clubCalendarItem.create).not.toHaveBeenCalled();
  expect(mocks.prisma.clubCalendarItem.createManyAndReturn).not.toHaveBeenCalled();
  expect(mocks.prisma.clubCalendarItem.updateMany).not.toHaveBeenCalled();
  expect(mocks.prisma.clubCalendarItem.deleteMany).not.toHaveBeenCalled();
  expect(mocks.prisma.clubCalendarReminderSetting.upsert).not.toHaveBeenCalled();
  expect(mocks.writeAuditLog).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-02-20T18:00:00.000Z"));
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.prisma.$transaction.mockImplementation(async (work: (tx: typeof mocks.prisma) => unknown) => work(mocks.prisma));
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
  mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  mocks.prisma.clubCalendarItem.findMany.mockResolvedValue([
    { id: "item-1", kind: "MEETING", title: "Weekly meeting", date: "2027-03-02", startTime: "18:30", endTime: "20:00", location: "Fellowship hall", notes: "Private note", seriesId: "series-1" },
    { id: "item-2", kind: "OUTING", title: "Canoe trip", date: "2027-03-06", startTime: null, endTime: null, location: null, notes: null, seriesId: null },
  ]);
  mocks.publishedClubForm.mockResolvedValue({ slug: "club", definition: {} });
  mocks.clubFormProblem.mockReturnValue(null);
  mocks.prisma.clubCalendarItem.create.mockResolvedValue({ id: "item-9", kind: "MEETING" });
  mocks.prisma.clubCalendarItem.createManyAndReturn.mockImplementation(async ({ data }: { data: Array<{ date: string }> }) => data.map((row, index) => ({ id: `new-${index + 1}`, date: row.date })));
  mocks.prisma.clubCalendarItem.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.clubCalendarItem.findFirst.mockResolvedValue({ id: "item-1", kind: "MEETING", date: "2027-03-02", seriesId: "series-1", title: "Weekly meeting", startTime: "18:30", endTime: "20:00", location: "Fellowship hall", notes: "Private note" });
  mocks.prisma.clubCalendarItem.deleteMany.mockResolvedValue({ count: 1 });
  mocks.prisma.clubCalendarReminderSetting.findUnique.mockResolvedValue(null);
  mocks.prisma.event.findMany.mockResolvedValue([]);
  mocks.listPublicCalendarItems.mockResolvedValue([]);
});

describe("who can use the new writes", () => {
  it.each(["DIRECTOR", "DEPUTY"] as const)("lets a club %s do all four", async (role) => {
    signedInAs(role);
    for (const [, attempt] of attempts) expect([200, 201]).toContain((await attempt()).status);
    expect(mocks.writeAuditLog.mock.calls.map(([entry]) => entry.action)).toEqual([
      "CLUB_CALENDAR_SERIES_ADDED",
      "CLUB_CALENDAR_SERIES_UPDATED",
      "CLUB_CALENDAR_SERIES_DELETED",
      "CLUB_CALENDAR_REMINDERS_TURNED_ON",
    ]);
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("refuses a club %s with 403 on every one and writes nothing", async (role) => {
    signedInAs(role);
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(403);
    nothingWritten();
  });

  it("answers 404 to another club's director and to an Area Coordinator (no role in this club)", async () => {
    signedInAs("DIRECTOR", "club-2");
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(404);
    signedInAs(null);
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(404);
    nothingWritten();
  });

  it("answers 401 to staff with no act-as, and lets staff acting as this club's director in, recorded by user", async () => {
    mocks.currentStaffActingContext.mockResolvedValue(null);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(401);
    nothingWritten();
    actingAsDirector();
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect((await POST(json("POST", repeating), orgParams)).status).toBe(201);
    expect(mocks.prisma.clubCalendarItem.createManyAndReturn.mock.calls[0]![0].data[0]).toMatchObject({ createdByUserId: "staff-1", createdByAccountId: null });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ actorUserId: "staff-1", metadata: { actAsId: "act-1" } });
  });

  it("answers 404 and writes nothing while the club calendar is off", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(404);
    nothingWritten();
  });
});

describe("repeating meetings", () => {
  it("makes one item per date, all sharing a series id, with the same fields and the creator", async () => {
    signedInAs("DIRECTOR");
    const response = await POST(json("POST", repeating), orgParams);
    expect(response.status).toBe(201);
    expect((await response.json()).item).toEqual({ id: "new-1", count: 4 });
    const data = mocks.prisma.clubCalendarItem.createManyAndReturn.mock.calls[0]![0].data as Array<Record<string, unknown>>;
    expect(data.map((row) => row.date)).toEqual(["2027-03-02", "2027-03-09", "2027-03-16", "2027-03-23"]);
    expect(new Set(data.map((row) => row.seriesId)).size).toBe(1);
    expect(data[0]!.seriesId).toEqual(expect.any(String));
    expect(data.every((row) => row.organizationId === "club-1" && row.title === "Weekly meeting" && row.createdByAccountId === "account-1")).toBe(true);
    expect(mocks.prisma.clubCalendarItem.create).not.toHaveBeenCalled();
  });

  it("audits ids, the frequency and a count, never the title, place or notes", async () => {
    signedInAs("DIRECTOR");
    await POST(json("POST", repeating), orgParams);
    const entry = mocks.writeAuditLog.mock.calls[0]![0];
    expect(entry.metadata).toMatchObject({ organizationId: "club-1", kind: "MEETING", frequency: "WEEKLY", count: 4, actorAttendeeAccountId: "account-1" });
    expect(JSON.stringify(entry)).not.toMatch(/Weekly meeting|Fellowship|Private note|18:30/);
  });

  it("adds a plain meeting as one item with no series id", async () => {
    signedInAs("DIRECTOR");
    expect((await POST(json("POST", meeting), orgParams)).status).toBe(201);
    expect(mocks.prisma.clubCalendarItem.create.mock.calls[0]![0].data.seriesId).toBeNull();
    expect(mocks.writeAuditLog.mock.calls[0]![0].action).toBe("CLUB_CALENDAR_ITEM_ADDED");
  });

  it.each([
    ["an outing that repeats", { ...repeating, kind: "OUTING" }],
    ["an end before the first date", { ...meeting, repeat: { frequency: "WEEKLY", until: "2027-03-01" } }],
    ["an end more than a year out", { ...meeting, repeat: { frequency: "WEEKLY", until: "2029-01-01" } }],
    ["an unknown frequency", { ...meeting, repeat: { frequency: "DAILY", until: "2027-03-23" } }],
  ])("answers 400 for %s and writes nothing", async (_name, body) => {
    signedInAs("DIRECTOR");
    expect((await POST(json("POST", body), orgParams)).status).toBe(400);
    nothingWritten();
  });

  it("changes only this item by default, and keeps its own date", async () => {
    signedInAs("DIRECTOR");
    expect((await PATCH(json("PATCH", { ...meeting, title: "Moved meeting", date: "2027-03-03" }, "/item-1"), itemParams)).status).toBe(200);
    expect(mocks.prisma.clubCalendarItem.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.clubCalendarItem.updateMany.mock.calls[0]![0]).toMatchObject({ where: { id: "item-1", organizationId: "club-1" }, data: { title: "Moved meeting", date: "2027-03-03" } });
    expect(mocks.writeAuditLog.mock.calls[0]![0].action).toBe("CLUB_CALENDAR_ITEM_UPDATED");
  });

  it("changes this item and every later item of its series, in this club only, without moving the later dates", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubCalendarItem.updateMany.mockResolvedValueOnce({ count: 3 }).mockResolvedValueOnce({ count: 1 });
    expect((await PATCH(json("PATCH", { ...meeting, title: "New name", date: "2027-03-03", scope: "following" }, "/item-1"), itemParams)).status).toBe(200);
    const [rest, own] = mocks.prisma.clubCalendarItem.updateMany.mock.calls.map(([call]) => call);
    expect(rest).toMatchObject({ where: { organizationId: "club-1", seriesId: "series-1", date: { gt: "2027-03-02" }, id: { not: "item-1" } }, data: { title: "New name" } });
    expect(rest.data).not.toHaveProperty("date");
    // Only the field that changed (the title) goes to the later items; their own times, place and notes are left alone.
    expect(Object.keys(rest.data).sort()).toEqual(["title", "updatedByAccountId", "updatedByUserId"]);
    expect(own).toMatchObject({ where: { id: "item-1", organizationId: "club-1" }, data: { date: "2027-03-03" } });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_CALENDAR_SERIES_UPDATED", metadata: { organizationId: "club-1", seriesId: "series-1", count: 4 } });
    expect(JSON.stringify(mocks.writeAuditLog.mock.calls)).not.toMatch(/New name|Fellowship|Private note/);
  });

  it("applies nothing to later items when no field changed, only this item's own date", async () => {
    signedInAs("DIRECTOR");
    expect((await PATCH(json("PATCH", { ...meeting, date: "2027-03-03", scope: "following" }, "/item-1"), itemParams)).status).toBe(200);
    expect(mocks.prisma.clubCalendarItem.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.clubCalendarItem.updateMany.mock.calls[0]![0].where).toEqual({ id: "item-1", organizationId: "club-1" });
    expect(mocks.writeAuditLog.mock.calls[0]![0].action).toBe("CLUB_CALENDAR_ITEM_UPDATED");
  });

  it("sends a cleared field (a removed location) to the later items as null", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubCalendarItem.updateMany.mockResolvedValueOnce({ count: 2 }).mockResolvedValueOnce({ count: 1 });
    await PATCH(json("PATCH", { kind: "MEETING", title: "Weekly meeting", date: "2027-03-02", startTime: "18:30", endTime: "20:00", notes: "Private note", scope: "following" }, "/item-1"), itemParams);
    expect(mocks.prisma.clubCalendarItem.updateMany.mock.calls[0]![0].data).toMatchObject({ location: null });
  });

  it("refuses a series time change that would put a later, individually edited meeting's end before its start", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubCalendarItem.findMany.mockResolvedValueOnce([{ startTime: "18:30", endTime: "20:00" }, { startTime: "19:30", endTime: null }]);
    const response = await PATCH(json("PATCH", { ...meeting, endTime: "19:00", scope: "following" }, "/item-1"), itemParams);
    expect(response.status).toBe(409);
    expect((await response.json()).message).toMatch(/later meetings/i);
    nothingWritten();
  });

  it("applies a series time change when every later meeting still fits", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubCalendarItem.findMany.mockResolvedValueOnce([{ startTime: "18:30", endTime: "20:00" }, { startTime: "17:00", endTime: null }]);
    mocks.prisma.clubCalendarItem.updateMany.mockResolvedValueOnce({ count: 2 }).mockResolvedValueOnce({ count: 1 });
    expect((await PATCH(json("PATCH", { ...meeting, endTime: "19:00", scope: "following" }, "/item-1"), itemParams)).status).toBe(200);
  });

  it("treats 'the rest of the series' on an item with no series as just that item", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubCalendarItem.findFirst.mockResolvedValue({ id: "item-2", kind: "OUTING", date: "2027-03-06", seriesId: null, title: "Canoe trip", startTime: null, endTime: null, location: null, notes: null });
    expect((await PATCH(json("PATCH", { ...meeting, scope: "following" }, "/item-2"), itemParams)).status).toBe(200);
    expect(mocks.prisma.clubCalendarItem.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.writeAuditLog.mock.calls[0]![0].action).toBe("CLUB_CALENDAR_ITEM_UPDATED");
  });

  it("deletes only this item by default, and this and the later ones with ?scope=following, scoped to the club and series", async () => {
    signedInAs("DIRECTOR");
    expect((await DELETE(json("DELETE", {}, "/item-1"), itemParams)).status).toBe(200);
    expect(mocks.prisma.clubCalendarItem.deleteMany).toHaveBeenCalledTimes(1);
    expect(mocks.writeAuditLog.mock.calls[0]![0].action).toBe("CLUB_CALENDAR_ITEM_DELETED");

    vi.clearAllMocks();
    mocks.prisma.clubCalendarItem.deleteMany.mockResolvedValueOnce({ count: 2 }).mockResolvedValueOnce({ count: 1 });
    mocks.prisma.clubCalendarItem.findFirst.mockResolvedValue({ id: "item-1", kind: "MEETING", date: "2027-03-02", seriesId: "series-1" });
    mocks.prisma.$transaction.mockImplementation(async (work: (tx: typeof mocks.prisma) => unknown) => work(mocks.prisma));
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
    mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
    mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
    signedInAs("DIRECTOR");
    const response = await DELETE(json("DELETE", {}, "/item-1?scope=following"), itemParams);
    expect((await response.json())).toEqual({ deleted: true, count: 3 });
    const [rest, own] = mocks.prisma.clubCalendarItem.deleteMany.mock.calls.map(([call]) => call);
    expect(rest.where).toEqual({ organizationId: "club-1", seriesId: "series-1", date: { gt: "2027-03-02" }, id: { not: "item-1" } });
    expect(own.where).toEqual({ id: "item-1", organizationId: "club-1" });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_CALENDAR_SERIES_DELETED", metadata: { count: 3, seriesId: "series-1" } });
  });

  it("reads an unknown scope on a delete as 'this' and refuses one on a change", async () => {
    signedInAs("DIRECTOR");
    expect((await DELETE(json("DELETE", {}, "/item-1?scope=everything"), itemParams)).status).toBe(200);
    expect(mocks.prisma.clubCalendarItem.deleteMany).toHaveBeenCalledTimes(1);
    expect((await PATCH(json("PATCH", { ...meeting, scope: "everything" }, "/item-1"), itemParams)).status).toBe(400);
  });

  it("answers 404 for an item that is not this club's, changing nothing", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubCalendarItem.findFirst.mockResolvedValue(null);
    expect((await PATCH(json("PATCH", { ...meeting, scope: "following" }, "/other"), itemParams)).status).toBe(404);
    expect((await DELETE(json("DELETE", {}, "/other?scope=following"), itemParams)).status).toBe(404);
    expect(mocks.prisma.clubCalendarItem.updateMany).not.toHaveBeenCalled();
    expect(mocks.prisma.clubCalendarItem.deleteMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

describe("the family reminder switch", () => {
  const stored = (over: Record<string, unknown> = {}) => ({ enabled: true, daysBefore: 2, includeRegistrarsAndReporters: false, includeFamilies: false, familiesActiveSince: null, ...over });

  it("is off with no row, and saving the defaults writes nothing", async () => {
    signedInAs("DIRECTOR");
    const response = await PUT(json("PUT", { enabled: false, daysBefore: 2, includeFamilies: false }, "/reminders"), orgParams);
    expect((await response.json()).reminder).toEqual({ enabled: false, daysBefore: 2, includeRegistrarsAndReporters: false, includeFamilies: false });
    nothingWritten();
  });

  it("records when families became live (reminders and the switch both on), and audits it without any address", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubCalendarReminderSetting.findUnique.mockResolvedValue(stored());
    const response = await PUT(json("PUT", { enabled: true, daysBefore: 2, includeFamilies: true }, "/reminders"), orgParams);
    expect((await response.json()).reminder.includeFamilies).toBe(true);
    expect(mocks.prisma.clubCalendarReminderSetting.upsert.mock.calls[0]![0].update).toMatchObject({ includeFamilies: true, familiesActiveSince: new Date("2027-02-20T18:00:00.000Z") });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_CALENDAR_REMINDER_FAMILIES_TURNED_ON", metadata: { includeFamilies: true, previousIncludeFamilies: false } });
    expect(JSON.stringify(mocks.writeAuditLog.mock.calls)).not.toMatch(/@/);
  });

  it("keeps the first switch-on moment through an unrelated change, and clears it when either switch goes off", async () => {
    signedInAs("DIRECTOR");
    const since = new Date("2027-01-05T15:00:00.000Z");
    mocks.prisma.clubCalendarReminderSetting.findUnique.mockResolvedValue(stored({ includeFamilies: true, familiesActiveSince: since }));
    await PUT(json("PUT", { enabled: true, daysBefore: 5 }, "/reminders"), orgParams);
    expect(mocks.prisma.clubCalendarReminderSetting.upsert.mock.calls[0]![0].update).toMatchObject({ includeFamilies: true, familiesActiveSince: since, daysBefore: 5 });
    await PUT(json("PUT", { enabled: false, daysBefore: 5 }, "/reminders"), orgParams);
    expect(mocks.prisma.clubCalendarReminderSetting.upsert.mock.calls[1]![0].update).toMatchObject({ enabled: false, includeFamilies: true, familiesActiveSince: null });
    // Reminders back on with the family switch still on starts fresh, so nothing reaches back.
    mocks.prisma.clubCalendarReminderSetting.findUnique.mockResolvedValue(stored({ enabled: false, includeFamilies: true, familiesActiveSince: null }));
    await PUT(json("PUT", { enabled: true, daysBefore: 5 }, "/reminders"), orgParams);
    expect(mocks.prisma.clubCalendarReminderSetting.upsert.mock.calls[2]![0].update.familiesActiveSince).toEqual(new Date("2027-02-20T18:00:00.000Z"));
    // Family switch off clears it.
    mocks.prisma.clubCalendarReminderSetting.findUnique.mockResolvedValue(stored({ includeFamilies: true, familiesActiveSince: since }));
    await PUT(json("PUT", { enabled: true, daysBefore: 2, includeFamilies: false }, "/reminders"), orgParams);
    expect(mocks.prisma.clubCalendarReminderSetting.upsert.mock.calls[3]![0].update).toMatchObject({ includeFamilies: false, familiesActiveSince: null });
    expect(mocks.writeAuditLog.mock.calls[3]![0].action).toBe("CLUB_CALENDAR_REMINDER_FAMILIES_TURNED_OFF");
  });

  it("records the earlier days when 'days before' is raised while families are live, keeps them through other saves, and clears them when families go off", async () => {
    signedInAs("DIRECTOR");
    const since = new Date("2027-01-05T15:00:00.000Z");
    mocks.prisma.clubCalendarReminderSetting.findUnique.mockResolvedValue(stored({ includeFamilies: true, familiesActiveSince: since }));
    await PUT(json("PUT", { enabled: true, daysBefore: 5 }, "/reminders"), orgParams);
    expect(mocks.prisma.clubCalendarReminderSetting.upsert.mock.calls[0]![0].update).toMatchObject({ daysBefore: 5, familiesPreviousDays: 2, familiesDaysChangedAt: new Date("2027-02-20T18:00:00.000Z") });
    // A second raise keeps the earliest earlier value.
    const changedAt = new Date("2027-02-20T18:00:00.000Z");
    mocks.prisma.clubCalendarReminderSetting.findUnique.mockResolvedValue(stored({ daysBefore: 5, includeFamilies: true, familiesActiveSince: since, familiesPreviousDays: 2, familiesDaysChangedAt: changedAt }));
    await PUT(json("PUT", { enabled: true, daysBefore: 7 }, "/reminders"), orgParams);
    expect(mocks.prisma.clubCalendarReminderSetting.upsert.mock.calls[1]![0].update).toMatchObject({ familiesPreviousDays: 2 });
    // An unrelated save keeps what was recorded.
    await PUT(json("PUT", { enabled: true, daysBefore: 5, includeRegistrarsAndReporters: true }, "/reminders"), orgParams);
    expect(mocks.prisma.clubCalendarReminderSetting.upsert.mock.calls[2]![0].update).toMatchObject({ familiesPreviousDays: 2, familiesDaysChangedAt: changedAt });
    await PUT(json("PUT", { enabled: true, daysBefore: 5, includeFamilies: false }, "/reminders"), orgParams);
    expect(mocks.prisma.clubCalendarReminderSetting.upsert.mock.calls[3]![0].update).toMatchObject({ familiesPreviousDays: null, familiesDaysChangedAt: null });
    // Raising it with families off records nothing.
    mocks.prisma.clubCalendarReminderSetting.findUnique.mockResolvedValue(stored());
    await PUT(json("PUT", { enabled: true, daysBefore: 6 }, "/reminders"), orgParams);
    expect(mocks.prisma.clubCalendarReminderSetting.upsert.mock.calls[4]![0].update).toMatchObject({ familiesPreviousDays: null });
  });

  it("leaves the family switch alone when a client does not send it", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubCalendarReminderSetting.findUnique.mockResolvedValue(stored({ includeFamilies: true, familiesActiveSince: new Date("2027-01-05T15:00:00.000Z") }));
    const response = await PUT(json("PUT", { enabled: true, daysBefore: 2 }, "/reminders"), orgParams);
    expect((await response.json()).reminder.includeFamilies).toBe(true);
    nothingWritten();
  });
});

describe("the page", () => {
  const march = { ...params, searchParams: Promise.resolve({ month: "2027-03" }) };
  const html = async () => renderToStaticMarkup((await ClubCalendarPage(march)) as ReactElement);

  it("shows the repeat choice and the family switch to a director, and none of it to a registrar or reporter", async () => {
    signedInAs("DIRECTOR");
    const page = await html();
    expect(page).toContain("Repeats");
    expect(page).toContain("Also remind parents and guardians");
    for (const role of ["REGISTRAR", "REPORTER"] as const) {
      signedInAs(role);
      const viewer = await html();
      expect(viewer).not.toContain("Also remind parents and guardians");
      expect(viewer).not.toContain("Repeats");
      expect(viewer).toContain("Weekly meeting");
    }
  });

  const eventRow = (id: string, slug: string, name: string, registered: boolean, day = "2027-03-13", over: Record<string, unknown> = {}) => ({
    isPublished: true, archivedAt: null, lifecycleState: null, registrationOpensOn: null, registrationClosesOn: null, waitlistEnabled: false, billingMode: "DEFERRED_ORGANIZATION_INVOICE", supportContact: null, locations: [], ...over,
    id, slug, name, startsAt: new Date(`${day}T15:00:00.000Z`), endsAt: new Date(`${day}T22:00:00.000Z`), timezone: "America/Chicago", location: "Synthetic Park",
    clubRegistrations: registered ? [{ id: `reg-${id}` }] : [],
  });

  it("lists club events beside its own items, saying in words which the club registered for, for every club role", async () => {
    mocks.prisma.event.findMany.mockResolvedValue([
      eventRow("e1", "area-day", "Synthetic Area Day", true),
      eventRow("e3", "rally", "Synthetic Rally", false, "2027-03-14"),
      eventRow("e2", "public-camporee", "Synthetic Camporee", true, "2027-03-20"),
    ]);
    mocks.listPublicCalendarItems.mockResolvedValue([
      { key: "event-e2", kind: "EVENT", title: "Synthetic Camporee", description: "", startsOn: "2027-03-20", endsOn: "2027-03-20", timeLabel: "", location: "", category: "", href: "/events/public-camporee", status: "SCHEDULED", registrationOpen: false },
    ]);
    for (const role of ["DIRECTOR", "DEPUTY", "REGISTRAR", "REPORTER"] as const) {
      signedInAs(role);
      const page = await html();
      expect(page).toContain("Event your club registered for");
      expect(page).toContain("Club event your club can register for");
      expect(page).toContain('href="/events/area-day"');
      expect(page.match(/Synthetic Area Day/g)).toHaveLength(2);
      // On the public calendar already: shown once, as that entry, marked as registered.
      expect(page.match(/Synthetic Camporee/g)).toHaveLength(2);
      expect(page).toContain("Conference event your club registered for");
    }
  });

  it("says a club event can be registered for only while registration is open, and leaves out one that is over", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-03-05T18:00:00.000Z"));
    try {
      mocks.prisma.event.findMany.mockResolvedValue([
        eventRow("e3", "rally", "Synthetic Rally", false, "2027-03-14"),
        eventRow("e4", "closed-day", "Synthetic Closed Day", false, "2027-03-15", { registrationClosesOn: "2027-03-01" }),
        eventRow("e5", "past-day", "Synthetic Past Day", false, "2027-03-02"),
        eventRow("e6", "past-reg", "Synthetic Went Day", true, "2027-03-02"),
      ]);
      signedInAs("DIRECTOR");
      const page = await html();
      expect(page.match(/Club event your club can register for/g)).toHaveLength(1);
      expect(page).toContain("Synthetic Closed Day");
      expect(page).not.toContain("Synthetic Past Day");
      // One the club registered for stays, even after it ended.
      expect(page).toContain("Synthetic Went Day");
      // The closed one carries the neutral label, on its own.
      expect(page.match(/>Club event</g)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the neutral label when an open club event has no published form the club portal can use", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-03-05T18:00:00.000Z"));
    try {
      mocks.prisma.event.findMany.mockResolvedValue([eventRow("e3", "rally", "Synthetic Rally", false, "2027-03-14")]);
      signedInAs("DIRECTOR");
      mocks.publishedClubForm.mockResolvedValue(null);
      expect(await html()).not.toContain("can register for");
      mocks.publishedClubForm.mockResolvedValue({ slug: "club", definition: {} });
      mocks.clubFormProblem.mockReturnValue("No attendee section.");
      expect(await html()).not.toContain("can register for");
      mocks.clubFormProblem.mockReturnValue(null);
      expect(await html()).toContain("can register for");
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks only for published, non-archived club events the club may use plus its own non-draft registrations, and reads no person", async () => {
    signedInAs("DIRECTOR");
    await html();
    const query = mocks.prisma.event.findMany.mock.calls[0]![0];
    expect(query.where).toMatchObject({ isPublished: true, archivedAt: null });
    // Only events offered to this club's kind (#1517); a club with no kind recorded reads as Pathfinder.
    expect(query.where.OR[0]).toEqual({ isPublished: true, archivedAt: null, audience: "CLUB", billingMode: "DEFERRED_ORGANIZATION_INVOICE", clubKinds: { has: "PATHFINDER" } });
    expect(query.where.OR[1]).toEqual({ clubRegistrations: { some: { organizationId: "club-1", registration: { status: { in: ["SUBMITTED", "CONFIRMED", "WAITLISTED"] } } } } });
    expect(JSON.stringify(query.select)).not.toMatch(/teamName|attendees|accountHolder|contact|email|registrationId/);
  });

  it("limits a visiting guest club to its own event, so another event never leaks", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true, guestEventId: "e9" });
    await html();
    expect(mocks.prisma.event.findMany.mock.calls[0]![0].where.OR[0]).toMatchObject({ id: "e9", audience: "CLUB" });
  });

  it("does not ask for another club's events", async () => {
    signedInAs("DIRECTOR", "club-2");
    expect(await ClubCalendarPage(params)).toBeNull();
    expect(mocks.prisma.event.findMany).not.toHaveBeenCalled();
  });
});
