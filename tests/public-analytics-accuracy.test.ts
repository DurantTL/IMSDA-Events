import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/** Calendar crawl limits, the bot rule, the public page patterns and what the funnel counts. Synthetic data only. */

vi.mock("server-only", () => ({}));
vi.mock("@/components/calendar-chip-scroll", () => ({ CalendarChipScroll: () => null }));

import robots from "@/app/robots";
import { CalendarViewBar } from "@/components/calendar-view-bar";
import { calendarHref, calendarLinkRel } from "@/modules/calendar/calendar-href";
import { isUnmatchedRoute, looksLikeBot, normalizePublicRoute, portalRoute } from "@/modules/public-metrics/pages-domain";

describe("calendar crawl limits", () => {
  it("asks crawlers to leave calendar query addresses alone and keeps the plain page open", () => {
    const rules = robots().rules as { allow: string[]; disallow: string[] };
    expect(rules.disallow).toContain("/calendar?");
    expect(rules.allow).toContain("/calendar");
  });

  it("marks only links with a query nofollow", () => {
    expect(calendarLinkRel(calendarHref({ view: "month" }))).toBeUndefined();
    expect(calendarLinkRel(calendarHref({ view: "year", year: "2027" }))).toBe("nofollow");
    const html = renderToStaticMarkup(createElement(CalendarViewBar, {
      activeFilter: "main", currentView: "month",
      tabs: [{ key: "month", label: "Month", href: "/calendar" }, { key: "list", label: "Upcoming", href: "/calendar?view=list" }],
      nav: { label: "March 2027", previous: { href: "/calendar?month=2027-02", label: "February 2027" }, next: { href: "/calendar?month=2027-04", label: "April 2027" }, todayHref: "/calendar" },
      chips: [{ slug: "youth", label: "Youth", href: "/calendar?filter=youth" }],
    }));
    const anchors = html.match(/<a [^>]*>/g) ?? [];
    expect(anchors.filter((a) => a.includes("?")).length).toBe(4);
    for (const anchor of anchors) expect(anchor.includes('rel="nofollow"'), anchor).toBe(anchor.includes("?"));
  });

  it("indexes the calendar only without a query", async () => {
    const source = readFileSync("app/(public)/calendar/page.tsx", "utf8");
    expect(source).toContain("robots: { index: !hasQuery, follow: true }");
  });
});

describe("bot rule", () => {
  it.each([
    "Mozilla/5.0 (compatible; MJ12bot/v2.0; +http://mj12bot.com/)",
    "office-dashboard-check/1.0",
    "meta-webindexer/1.1",
    "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
    "Mozilla/5.0 AppleWebKit/537.36 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)",
    "Mozilla/5.0 (compatible; GoogleOther)",
    "libwww-perl/6.72",
    "WhatsApp/2.23.20.0 A",
  ])("flags %s", (agent) => expect(looksLikeBot(agent)).toBe(true));

  it.each([
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/480.0]",
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UQ1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0 Mobile Safari/537.36 Telegram-Android/11.2",
    "Mozilla/5.0 (Linux; Android 11; CUBOT P40) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36",
  ])("does not flag %s", (agent) => expect(looksLikeBot(agent)).toBe(false));
});

describe("public page patterns", () => {
  const root = "app/(public)";
  const pages = (readdirSync(root, { recursive: true }) as string[])
    .filter((file) => file.endsWith("page.tsx"))
    .map((file) => `/${join(file, "..").replace(/\([^)]*\)\/?/g, "").replace(/^\.$/, "")}`.replace(/\/$/, ""));

  it("knows every public page, so none is listed as an unmatched address", () => {
    expect(pages.length).toBeGreaterThan(50);
    const unknown = pages
      .map((page) => [page, normalizePublicRoute(page.replace(/\[[^\]]+\]/g, "x"))])
      .filter(([, route]) => route !== portalRoute && route !== null && isUnmatchedRoute(route!));
    expect(unknown).toEqual([]);
  });

  it.each([
    ["/events/camp/day-passes", "/events/[slug]/day-passes"],
    ["/parent-signup/abc123", "/parent-signup/[link]"],
    ["/parent-signup/status/abc123", "/parent-signup/status/[link]"],
    ["/youth-approval/abc123", "/youth-approval/[link]"],
  ])("counts %s as %s", (path, pattern) => expect(normalizePublicRoute(path)).toBe(pattern));
});

describe("day passes in the registration funnel", () => {
  it("counts a start only while the order form is shown", () => {
    const page = readFileSync("app/(public)/events/[eventSlug]/day-passes/page.tsx", "utf8");
    expect(page).toContain('{passes.open && <PublicMetricsBeacon hits={[{ metric: "REGISTRATION_START", dimension: passes.event.slug }]} />}');
  });
});
