import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { calendarHref, parseCalendarView } from "@/modules/calendar/calendar-href";
import { CalendarSubscribe } from "@/components/calendar-subscribe";
import { CalendarViewBar } from "@/components/calendar-view-bar";
import { calendarGridRows, calendarMoreLabel, monthGrid, weekBarLayout, type CalendarItem } from "@/modules/calendar/domain";
import {
  buildCalendarFilterGroups,
  defaultCalendarFilter,
  filterByGroup,
  resolveCalendarFilter,
} from "@/modules/calendar/filter-groups";

const item = (key: string, category: string, overrides: Partial<CalendarItem> = {}): CalendarItem =>
  ({
    key, kind: "ENTRY", title: `Synthetic ${key}`, description: "", startsOn: "2026-03-04", endsOn: "2026-03-04", timeLabel: "", location: "",
    category, href: null, status: "SCHEDULED", registrationOpen: false, ...overrides,
  }) as CalendarItem;

const everyItem = [
  item("pf", "Pathfinders"),
  item("ad", "ADVENTURERS"),
  item("camp", "Camps"),
  item("min", "Ministries"),
  item("school", "Schools"),
  item("meet", "Meetings"),
  item("closed", "Office closure", { isClosure: true }),
  item("holiday", "Holidays"),
  item("other", "Something new"),
  item("plain-event", "", { kind: "EVENT" }),
  item("club-event", "", { kind: "EVENT", clubEvent: true }),
  item("club-flag-on-entry", "Youth", { clubEvent: true }),
];
// Synthetic homepage tiles (#1611): the six chips come from these.
const tiles = [
  { position: 1, name: "Pathfinders", categories: ["Pathfinders"] },
  { position: 2, name: "Adventurers", categories: ["Adventurers"] },
  { position: 3, name: "Women's Ministries", categories: ["Women's Ministries"] },
  { position: 4, name: "Men's Ministries", categories: ["Men's Ministries"] },
  { position: 5, name: "Camp Heritage", categories: ["Camps"] },
  { position: 6, name: "Youth", categories: ["Youth", "Young Adults"] },
];
const calendarFilterGroups = buildCalendarFilterGroups(tiles);
const keys = (slug: string) => filterByGroup(everyItem, slug, calendarFilterGroups).map((entry) => entry.key);

describe("calendar filter groups (#1249, #1611)", () => {
  it("lists the chips in order, with Main events as the default", () => {
    expect(calendarFilterGroups.map((group) => group.label)).toEqual([
      "Main events", "Pathfinders", "Adventurers", "Women's Ministries", "Men's Ministries", "Camp Heritage", "Youth", "Schools", "Meetings", "Office closed & holidays", "Everything",
    ]);
    expect(defaultCalendarFilter).toBe("main");
    expect(new Set(calendarFilterGroups.map((group) => group.slug)).size).toBe(calendarFilterGroups.length);
  });

  it("makes Main events everything except Schools, Meetings and closures and holidays", () => {
    expect(keys("main")).toEqual(["pf", "ad", "camp", "min", "other", "plain-event", "club-event", "club-flag-on-entry"]);
  });

  it("gives each chip exactly its own categories, matched in any case", () => {
    expect(keys("ministry-1")).toEqual(["pf"]);
    expect(keys("ministry-2")).toEqual(["ad"]);
    expect(keys("ministry-5")).toEqual(["camp"]);
    expect(keys("schools")).toEqual(["school"]);
    expect(keys("meetings")).toEqual(["meet"]);
    expect(keys("closed")).toEqual(["closed", "holiday"]);
  });

  it("shows a category in no group only under Main events and Everything", () => {
    const inGroups = calendarFilterGroups.filter((group) => keys(group.slug).includes("other")).map((group) => group.slug);
    expect(inGroups).toEqual(["main", "everything"]);
  });

  it("returns every item for Everything and falls back to Main events for an unknown slug", () => {
    expect(keys("everything")).toHaveLength(everyItem.length);
    expect(keys("nonsense")).toEqual(keys("main"));
  });

  it("resolves the URL: a filter wins, an old category link maps sensibly, and no param is the default", () => {
    expect(resolveCalendarFilter(undefined, undefined, calendarFilterGroups)).toEqual({ slug: "main" });
    expect(resolveCalendarFilter("ministry-5", "Pathfinders", calendarFilterGroups)).toEqual({ slug: "ministry-5" });
    expect(resolveCalendarFilter("bogus", undefined, calendarFilterGroups)).toEqual({ slug: "main" });
    expect(resolveCalendarFilter(undefined, "camps", calendarFilterGroups)).toEqual({ slug: "ministry-5" });
    expect(resolveCalendarFilter(undefined, "Office closure", calendarFilterGroups)).toEqual({ slug: "closed" });
    expect(resolveCalendarFilter(undefined, "Retreats", calendarFilterGroups)).toEqual({ slug: "everything", category: "Retreats" });
  });
});

describe("month grid '+N more' (#1249)", () => {
  const week = monthGrid({ year: 2026, month: 3 })[0];
  const day = (count: number) => Array.from({ length: count }, (_, index) => item(`d${index}`, "Youth", { startsOn: "2026-03-02", endsOn: "2026-03-02" }));

  it("shows two rows and counts the rest on the day", () => {
    expect(calendarGridRows).toBe(2);
    expect(weekBarLayout(week, day(2), calendarGridRows).hiddenByDay).toEqual([0, 0, 0, 0, 0, 0, 0]);
    const three = weekBarLayout(week, day(3), calendarGridRows);
    expect(three.bars).toHaveLength(2);
    expect(three.hiddenByDay).toEqual([0, 1, 0, 0, 0, 0, 0]);
    expect(weekBarLayout(week, day(8), calendarGridRows).hiddenByDay[1]).toBe(6);
  });

  it("counts a hidden multi-day item on every day it covers and words the link", () => {
    const rows = [item("a", "Youth", { startsOn: "2026-03-02", endsOn: "2026-03-04" }), item("b", "Youth", { startsOn: "2026-03-02", endsOn: "2026-03-04" })];
    const { hiddenByDay } = weekBarLayout(week, [...rows, item("c", "Youth", { startsOn: "2026-03-03", endsOn: "2026-03-03" })], calendarGridRows);
    expect(hiddenByDay).toEqual([0, 0, 1, 0, 0, 0, 0]);
    expect(calendarMoreLabel(3)).toBe("+3 more");
  });
});

describe("sticky view bar and compact subscribe (#1249)", () => {
  it("renders every tab it is given, so a Year tab is one more entry", () => {
    const markup = renderToStaticMarkup(createElement(CalendarViewBar, {
      tabs: [{ key: "month", label: "Month", href: "/calendar" }, { key: "list", label: "Upcoming", href: "/calendar?view=list" }, { key: "year", label: "Year", href: "/calendar?view=year" }],
      currentView: "year",
      chips: calendarFilterGroups.map((group) => ({ slug: group.slug, label: group.label, href: `/calendar?filter=${group.slug}` })),
      activeFilter: "ministry-1",
    }));
    expect(markup).toContain('aria-current="page" rel="nofollow" href="/calendar?view=year">');
    expect(markup).toMatch(/Year<\/a>/);
    expect(markup).toContain('aria-current="page" rel="nofollow" href="/calendar?filter=ministry-1">Pathfinders');
    expect(markup).not.toContain("<button");
    expect(markup).not.toContain("calendar-month-nav");
  });

  it("opens the same subscribe choices from one header button", () => {
    const links = { google: "https://g.test/x", outlook: "https://o.test/x", outlookWork: "https://w.test/x", apple: "webcal://a.test/x", webcalUrl: "webcal://a.test/x", feedUrl: "https://a.test/x.ics" };
    const markup = renderToStaticMarkup(createElement(CalendarSubscribe, { links, variant: "button" }));
    expect(markup).toContain("Add to my calendar");
    expect(markup).toContain('aria-expanded="false"');
    for (const label of ["Google Calendar", "Outlook.com", "Outlook (work or school)", "Apple Calendar", "ICS link", "Copy link"]) expect(markup).toContain(label);
    expect(markup).not.toContain("<h2");
  });
});

describe("calendar URLs and sticky bar css (#1249)", () => {
  it("builds links that leave out the default view and filter, and reads the view param", () => {
    expect(calendarHref({})).toBe("/calendar");
    expect(calendarHref({ view: "month", month: "2026-03", filter: "main" })).toBe("/calendar?month=2026-03");
    expect(calendarHref({ view: "list", filter: "club", date: "2026-03-02" }, "x")).toBe("/calendar?view=list&filter=club&date=2026-03-02#x");
    expect(parseCalendarView("list")).toBe("list");
    expect(parseCalendarView("bogus")).toBe("month");
    expect(parseCalendarView(undefined)).toBe("month");
  });

  const css = readFileSync("app/globals.css", "utf8");
  it("keeps the chips on one line and sizes the side panel and scroll padding from one bar-height variable", () => {
    expect(css).toMatch(/\.calendar-sticky-bar \.calendar-categories \{ flex-wrap: nowrap; overflow-x: auto;/);
    expect(css).toContain("html:has(.calendar-sticky-bar) { scroll-padding-top: calc(var(--calendar-bar-height) + 12px); }");
    expect(css).toContain("top: calc(var(--calendar-bar-height) + 12px)");
    expect(css).toMatch(/@media \(max-height: 560px\) \{\s*\.calendar-sticky-bar \{ position: static; \}/);
    expect(css).toMatch(/:root \.calendar-sticky-bar \.calendar-month-nav \.secondary-button \{ width: 44px; min-width: 44px; min-height: 44px; \}/);
  });
});
