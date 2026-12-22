import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club calendar extras (#1999), the pure parts: repeating meetings, the registered-event rows on the agenda and the
 * family reminder rules. Dates are pinned (the conference zone is America/Chicago) and everything is synthetic.
 */

vi.mock("server-only", () => ({}));

import {
  buildAgenda,
  calendarReminderEmail,
  familyLeadDays,
  familyReminderEligible,
  familyReminderEmail,
  familyReminderIdempotencyKey,
  reminderIsDue,
} from "@/modules/club-calendar/domain";
import { CLUB_SERIES_MAX_OCCURRENCES, seriesDates, seriesProblem } from "@/modules/club-calendar/series";
import { clubCalendarCreateSchema, clubCalendarItemUpdateSchema, clubCalendarReminderSettingSchema, clubCalendarScopeSchema } from "@/modules/club-calendar/schemas";

describe("repeating meetings", () => {
  it("lists a weekly series up to and including the end date", () => {
    expect(seriesDates("2027-03-02", "WEEKLY", "2027-03-23")).toEqual(["2027-03-02", "2027-03-09", "2027-03-16", "2027-03-23"]);
    expect(seriesDates("2027-03-02", "WEEKLY", "2027-03-22")).toEqual(["2027-03-02", "2027-03-09", "2027-03-16"]);
  });

  it("lists every other week", () => {
    expect(seriesDates("2027-03-02", "BIWEEKLY", "2027-04-13")).toEqual(["2027-03-02", "2027-03-16", "2027-03-30", "2027-04-13"]);
  });

  it("lists a monthly series on the same day, using a short month's last day and then returning", () => {
    expect(seriesDates("2027-01-31", "MONTHLY", "2027-05-31")).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
    expect(seriesDates("2027-11-15", "MONTHLY", "2028-02-15")).toEqual(["2027-11-15", "2027-12-15", "2028-01-15", "2028-02-15"]);
  });

  it("is one date when the end is the first date, and empty for a bad range", () => {
    expect(seriesDates("2027-03-02", "WEEKLY", "2027-03-02")).toEqual(["2027-03-02"]);
    expect(seriesDates("2027-03-02", "WEEKLY", "2027-03-01")).toEqual([]);
    expect(seriesDates("2027-02-30", "WEEKLY", "2027-03-30")).toEqual([]);
  });

  it("stops past the cap so a long series cannot run away", () => {
    expect(seriesDates("2027-01-01", "WEEKLY", "2040-01-01").length).toBe(CLUB_SERIES_MAX_OCCURRENCES + 1);
  });

  it("explains a choice that cannot be used", () => {
    expect(seriesProblem("2027-03-02", "WEEKLY", "2027-03-01")).toMatch(/before the first meeting/);
    expect(seriesProblem("2027-03-02", "WEEKLY", "2029-03-01")).toMatch(/about a year/);
    expect(seriesProblem("2027-03-02", "WEEKLY", "")).toMatch(/Enter the date/);
    expect(seriesProblem("2027-03-02", "WEEKLY", "2027-12-28")).toBeNull();
    // The longest allowed weekly series (400 days) fits under the cap.
    expect(seriesProblem("2027-01-01", "WEEKLY", "2028-02-05")).toBeNull();
  });
});

describe("the add and change schemas", () => {
  const meeting = { kind: "MEETING", title: "Club meeting", date: "2027-03-02" };

  it("accepts a meeting that repeats, and a plain item", () => {
    expect(clubCalendarCreateSchema.safeParse(meeting).success).toBe(true);
    expect(clubCalendarCreateSchema.safeParse({ ...meeting, repeat: { frequency: "WEEKLY", until: "2027-05-25" } }).success).toBe(true);
  });

  it("refuses a repeating outing or deadline, an unknown frequency and a bad end date", () => {
    const outing = clubCalendarCreateSchema.safeParse({ ...meeting, kind: "OUTING", repeat: { frequency: "WEEKLY", until: "2027-05-25" } });
    expect(outing.success).toBe(false);
    expect(clubCalendarCreateSchema.safeParse({ ...meeting, repeat: { frequency: "DAILY", until: "2027-05-25" } }).success).toBe(false);
    const early = clubCalendarCreateSchema.safeParse({ ...meeting, repeat: { frequency: "WEEKLY", until: "2027-03-01" } });
    expect(early.success).toBe(false);
    if (!early.success) expect(early.error.issues[0]!.path).toEqual(["repeat", "until"]);
    expect(clubCalendarCreateSchema.safeParse({ ...meeting, repeat: { frequency: "WEEKLY", until: "2028-12-01" } }).success).toBe(false);
  });

  it("takes a scope only on a change, and reads a delete scope as 'this' unless it says 'following'", () => {
    expect(clubCalendarItemUpdateSchema.parse({ ...meeting, scope: "following" }).scope).toBe("following");
    expect(clubCalendarItemUpdateSchema.safeParse({ ...meeting, scope: "everything" }).success).toBe(false);
    expect(clubCalendarCreateSchema.safeParse({ ...meeting, scope: "following" }).success).toBe(false);
    expect(clubCalendarScopeSchema.parse("following")).toBe("following");
    expect(clubCalendarScopeSchema.parse("all")).toBe("this");
  });

  it("takes the family switch as a boolean only", () => {
    expect(clubCalendarReminderSettingSchema.parse({ enabled: true, daysBefore: 2, includeFamilies: true }).includeFamilies).toBe(true);
    expect(clubCalendarReminderSettingSchema.parse({ enabled: true, daysBefore: 2 }).includeFamilies).toBeUndefined();
    expect(clubCalendarReminderSettingSchema.safeParse({ enabled: true, daysBefore: 2, includeFamilies: "yes" }).success).toBe(false);
  });
});

describe("events the club registered for on the agenda", () => {
  const registered = { registered: true, id: "e1", slug: "area-day", title: "Synthetic Area Day", startsOn: "2027-03-12", endsOn: "2027-03-13", timeLabel: "9:00 AM", location: "Synthetic Park" };

  it("lists them with a plain-words label, a link and the month's own dates", () => {
    const agenda = buildAgenda({ clubItems: [], conferenceItems: [], registeredEvents: [{ ...registered, startsOn: "2027-02-27" }], from: "2027-03-01", to: "2027-03-31" });
    expect(agenda).toHaveLength(1);
    expect(agenda[0]).toMatchObject({ source: "REGISTERED", label: "Event your club registered for", title: "Synthetic Area Day", startsOn: "2027-03-01", endsOn: "2027-03-13", href: "/events/area-day" });
    expect(agenda[0]!.itemId).toBeUndefined();
  });

  it("leaves out an event outside the month and shows nothing when there are none", () => {
    expect(buildAgenda({ clubItems: [], conferenceItems: [], registeredEvents: [registered], from: "2027-04-01", to: "2027-04-30" })).toEqual([]);
    expect(buildAgenda({ clubItems: [], conferenceItems: [], from: "2027-03-01", to: "2027-03-31" })).toEqual([]);
  });

  it("labels a club event it could register for, and never shows an event twice when the public calendar lists it", () => {
    const open = { ...registered, registered: false, registrationOpen: true, id: "e5", slug: "rally", title: "Synthetic Rally" };
    expect(buildAgenda({ clubItems: [], conferenceItems: [], registeredEvents: [open], from: "2027-03-01", to: "2027-03-31" })[0]).toMatchObject({ source: "AVAILABLE", label: "Club event your club can register for" });
    expect(buildAgenda({ clubItems: [], conferenceItems: [], registeredEvents: [{ ...open, registrationOpen: false }], from: "2027-03-01", to: "2027-03-31" })[0]).toMatchObject({ source: "AVAILABLE", label: "Club event" });
    const conference = (key: string, href: string) => ({ key, kind: "EVENT", title: "T", href, startsOn: "2027-03-12", endsOn: "2027-03-12", timeLabel: "", location: "" }) as never;
    const byKey = buildAgenda({ clubItems: [], conferenceItems: [conference("event-e1", "/events/area-day")], registeredEvents: [registered], from: "2027-03-01", to: "2027-03-31" });
    expect(byKey).toHaveLength(1);
    expect(byKey[0]).toMatchObject({ source: "CONFERENCE", label: "Conference event your club registered for" });
    const byLink = buildAgenda({ clubItems: [], conferenceItems: [conference("entry-7", "/events/area-day")], registeredEvents: [{ ...registered, registered: false }], from: "2027-03-01", to: "2027-03-31" });
    expect(byLink).toHaveLength(1);
    expect(byLink[0]!.label).toBe("Conference event");
    expect(buildAgenda({ clubItems: [], conferenceItems: [conference("event-e2", "/events/other")], registeredEvents: [registered], from: "2027-03-01", to: "2027-03-31" })).toHaveLength(2);
  });

  it("marks a club item that belongs to a series, so the editor can offer 'the rest of the series'", () => {
    const base = { kind: "MEETING" as const, title: "Meeting", startTime: null, endTime: null, location: null, notes: null };
    const agenda = buildAgenda({ clubItems: [{ ...base, id: "a", date: "2027-03-02", seriesId: "s1" }, { ...base, id: "b", date: "2027-03-03", seriesId: null }], conferenceItems: [], from: "2027-03-01", to: "2027-03-31" });
    expect(agenda.map((entry) => [entry.itemId, entry.inSeries])).toEqual([["a", true], ["b", false]]);
  });
});

describe("family reminder rules", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("goes only for an item whose reminder time (8 a.m. Central on its first due day) is after the switch was turned on", () => {
    // An item on 2027-03-10 with 2 days before is due from 8:00 a.m. CST on 2027-03-08, which is 14:00 UTC.
    expect(familyReminderEligible("2027-03-10", 2, new Date("2027-03-08T13:59:59.000Z"))).toBe(true);
    expect(familyReminderEligible("2027-03-10", 2, new Date("2027-03-08T14:00:00.000Z"))).toBe(true);
    expect(familyReminderEligible("2027-03-10", 2, new Date("2027-03-08T14:00:01.000Z"))).toBe(false);
    // Switched on the same day it is due, later in the day: not retroactive.
    expect(familyReminderEligible("2027-03-10", 2, new Date("2027-03-08T20:00:00.000Z"))).toBe(false);
    // Switched on weeks earlier: fine.
    expect(familyReminderEligible("2027-03-10", 2, new Date("2027-02-01T12:00:00.000Z"))).toBe(true);
  });

  it("is never eligible without a recorded switch-on moment or with bad input", () => {
    expect(familyReminderEligible("2027-03-10", 2, null)).toBe(false);
    expect(familyReminderEligible("2027-03-10", 2, undefined)).toBe(false);
    expect(familyReminderEligible("not-a-date", 2, new Date("2027-01-01T00:00:00Z"))).toBe(false);
    expect(familyReminderEligible("2027-03-10", 0, new Date("2027-01-01T00:00:00Z"))).toBe(false);
  });

  it("uses the daylight saving time of the due day (8 a.m. CDT is 13:00 UTC)", () => {
    expect(familyReminderEligible("2027-03-17", 2, new Date("2027-03-15T13:00:00.000Z"))).toBe(true);
    expect(familyReminderEligible("2027-03-17", 2, new Date("2027-03-15T13:00:01.000Z"))).toBe(false);
  });

  it("keeps the earlier lead time for an item whose raised reminder time had already passed when days were raised", () => {
    const setting = { daysBefore: 5, familiesPreviousDays: 2, familiesDaysChangedAt: new Date("2027-03-10T15:00:00.000Z") };
    // Item on the 12th: 5 days before is 8 a.m. on the 7th, already past at the change, so it keeps 2 days.
    expect(familyLeadDays("2027-03-12", setting)).toBe(2);
    // Item on the 20th: the new reminder time (the 15th) is still ahead, so the new days apply.
    expect(familyLeadDays("2027-03-20", setting)).toBe(5);
    // No change recorded, or the days were lowered: the club's days.
    expect(familyLeadDays("2027-03-12", { daysBefore: 5 })).toBe(5);
    expect(familyLeadDays("2027-03-12", { ...setting, daysBefore: 1 })).toBe(1);
  });

  it("agrees with the leaders' due rule on when the window opens", () => {
    expect(reminderIsDue("2027-03-10", 2, new Date("2027-03-08T14:00:00.000Z"))).toBe(true);
    expect(reminderIsDue("2027-03-10", 2, new Date("2027-03-08T13:59:00.000Z"))).toBe(false);
  });

  it("writes an email with the item, date, time and place, and no notes, link or child", () => {
    const content = familyReminderEmail({ recipientName: "Pat Parent", clubName: "Test Pathfinders", item: { id: "i1", kind: "MEETING", title: "Weekly meeting", date: "2027-03-10", startTime: "18:30", endTime: "20:00", location: "Fellowship hall" } });
    expect(content.subject).toBe("Test Pathfinders: Meeting on Wednesday, March 10, 2027: Weekly meeting");
    expect(content.bodyText).toContain("Hello Pat Parent,");
    expect(content.bodyText).toContain("Time: 6:30 PM to 8:00 PM (Central time)");
    expect(content.bodyText).toContain("Where: Fellowship hall");
    expect(content.bodyText).not.toMatch(/https?:|notes/i);
  });

  it("keeps its outbox keys apart from the leaders' reminder keys", () => {
    const family = familyReminderIdempotencyKey("i1", "2027-03-10", " Pat@Example.Test ");
    expect(family).toBe("club-calendar-family-reminder:i1:2027-03-10:pat@example.test");
    const leader = calendarReminderEmail({ recipientName: "A", clubName: "C", item: { id: "i1", kind: "MEETING", title: "T", date: "2027-03-10", startTime: null, endTime: null, location: null }, calendarUrl: "https://events.example.test/x" });
    expect(leader.bodyText).toContain("https://events.example.test/x");
  });
});
