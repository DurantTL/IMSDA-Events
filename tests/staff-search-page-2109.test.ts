import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The full results page (#2109): sign-in, the chips a viewer sees, how the address becomes a read (group, page, the past and
 * cancelled choices), the short-words message, and the paging links. The service is mocked; its own rules are in
 * `staff-search-page-service-2109.test.ts`. Synthetic data only.
 */

const mocks = vi.hoisted(() => ({ session: vi.fn(), visible: vi.fn(), search: vi.fn(), rateLimit: vi.fn(), loginPath: vi.fn(), destinations: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  useRouter: () => ({ push: () => undefined, replace: () => undefined }),
  usePathname: () => "/search",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.session }));
vi.mock("@/modules/access/login-redirect", () => ({ staffLoginRedirectPath: mocks.loginPath }));
vi.mock("@/modules/rate-limit/service", () => ({ checkStaffSearchRateLimit: mocks.rateLimit }));
vi.mock("@/modules/staff-search/pages", () => ({ loadStaffSearchDestinations: mocks.destinations }));
vi.mock("@/modules/staff-search/service", () => ({ visibleStaffSearchGroups: mocks.visible, searchStaffRecords: mocks.search }));

import StaffSearchPage from "@/app/(workspace)/search/page";
import {
  emptyStaffSearchResult,
  staffSearchGroupChips,
  staffSearchPageHref,
  type StaffSearchGroupKey,
  type StaffSearchResult,
} from "@/modules/staff-search/domain";
import { buildSearchDestinations, searchDestinations } from "@/components/destination-search-model";
import { matchStaffSearchPages, resolveStaffSearchPage, staffSearchChipHref, staffSearchPagerLinks, staffSearchShortWordNotes } from "@/modules/staff-search/page-model";

const staff = { id: "usr_synthetic_staff", globalRole: null };

async function render(params: Record<string, string>) {
  const element = await StaffSearchPage({ searchParams: Promise.resolve(params) });
  return renderToStaticMarkup(element);
}

const chipLabels = (html: string) => [...html.matchAll(/<a[^>]*class="[^"]*chip[^"]*"[^>]*>(.*?)(?:<span|<\/a>)/g)].map((match) => match[1]);

function withClubs(count: number, more: boolean): StaffSearchResult {
  const result = emptyStaffSearchResult("synth");
  result.clubs = {
    items: Array.from({ length: count }, (_, index) => ({ id: `c_${index}`, name: `Synth Club ${index}`, city: "Synthville", sponsoringChurch: null, isActive: true, href: `/admin/organizations/c_${index}/club` })),
    more,
    seeAllHref: more ? "/search?q=synth&type=clubs" : null,
  };
  return result;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ user: staff });
  mocks.loginPath.mockResolvedValue("/login?next=/search");
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.visible.mockResolvedValue(["clubs", "events"] satisfies StaffSearchGroupKey[]);
  mocks.search.mockResolvedValue(emptyStaffSearchResult("synth"));
  mocks.destinations.mockResolvedValue([]);
});

describe("who may open the page", () => {
  it("sends a signed-out visitor to the staff sign-in and reads nothing", async () => {
    mocks.session.mockResolvedValue({ user: null });
    await expect(render({ q: "synth" })).rejects.toThrow("redirect:/login?next=/search");
    expect(mocks.visible).not.toHaveBeenCalled();
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("searches as the signed-in account, through the service the header search uses", async () => {
    await render({ q: "synth camp" });
    expect(mocks.search).toHaveBeenCalledWith(staff, "synth camp", expect.any(Date), expect.objectContaining({ groups: ["clubs", "events"] }));
    expect(mocks.rateLimit).toHaveBeenCalledWith(staff.id, expect.any(Number));
  });

  it("is never cached and is a staff page with the title Search", async () => {
    const source = (await import("node:fs")).readFileSync("app/(workspace)/search/page.tsx", "utf8");
    expect(source).toContain('export const dynamic = "force-dynamic"');
    expect(source).toContain('title="Search"');
    expect(await render({})).toContain("<h1");
  });

  it("shows the result count only on the All view, never on a chosen chip", async () => {
    const source = (await import("node:fs")).readFileSync("app/(workspace)/search/page.tsx", "utf8");
    expect(source).toContain("state.query && !state.type && !limited && !pastTheEnd && resultTotal > 0");
  });

  it("an account that can search no records still gets the page, with only the Pages chip", async () => {
    mocks.visible.mockResolvedValue([]);
    const html = await render({ q: "synth" });
    expect(chipLabels(html)).toEqual(["All", "Pages"]);
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.destinations).toHaveBeenCalledWith(staff, null);
  });
});

describe("filter chips", () => {
  it("lists All and only the groups the viewer may search, as links, with All marked", async () => {
    const html = await render({ q: "synth" });
    expect(chipLabels(html)).toEqual(["All", "Pages", "Clubs", "Events"]);
    expect(html).not.toContain("Money");
    expect(html).toContain('href="/search?q=synth&amp;type=clubs"');
    expect(html).toContain('href="/search?q=synth&amp;type=pages"');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });

  it("marks the chosen group and reads only it", async () => {
    mocks.search.mockResolvedValue(withClubs(3, false));
    const html = await render({ q: "synth", type: "clubs" });
    expect(html).toMatch(/aria-current="page"[^>]*>Clubs|>Clubs[^]*?aria-current/);
    expect(mocks.search).toHaveBeenCalledWith(staff, "synth", expect.any(Date), expect.objectContaining({ groups: ["clubs"], paging: { offset: 0, limit: 25 } }));
  });

  it("falls back to All for a group the viewer cannot search, an unknown one, or junk", async () => {
    for (const type of ["money", "churches", "nope", "__proto__", ""]) {
      mocks.search.mockClear();
      const html = await render({ q: "synth", type });
      expect(chipLabels(html)[0]).toBe("All");
      expect(html).toMatch(/aria-current="page"[^>]*>All/);
      expect(mocks.search).toHaveBeenCalledWith(staff, "synth", expect.any(Date), expect.objectContaining({ groups: ["clubs", "events"], paging: { offset: 0, limit: 5 } }));
    }
  });

  it("has a chip for every group, in the order of the header search, when a viewer may search them all", () => {
    const all = Object.keys(staffSearchGroupChips) as StaffSearchGroupKey[];
    expect(resolveStaffSearchPage({ q: "synth", type: "pages" }, []).type).toBe("pages");
    const state = resolveStaffSearchPage({ q: "synth" }, all);
    expect(state.groups).toEqual(all);
    expect(all.map((key) => staffSearchGroupChips[key])).toEqual(["People", "Club members", "Attendees", "Clubs", "Events", "Churches", "Money", "Other records"]);
  });
});

describe("past members and cancelled registrations", () => {
  it("shows each choice only with its own group", async () => {
    let html = await render({ q: "synth" });
    expect(html).not.toContain("Include past members");
    expect(html).not.toContain("Include cancelled");
    mocks.visible.mockResolvedValue(["members", "attendees", "clubs"]);
    html = await render({ q: "synth" });
    expect(html).toContain("Include past members");
    expect(html).toContain("Include cancelled");
    mocks.visible.mockResolvedValue(["attendees"]);
    html = await render({ q: "synth" });
    expect(html).not.toContain("Include past members");
    expect(html).toContain("Include cancelled");
  });

  it("passes a choice to the read only when the viewer may search that group", async () => {
    mocks.visible.mockResolvedValue(["members", "clubs"]);
    await render({ q: "pine", past: "1", cancelled: "1" });
    expect(mocks.search).toHaveBeenLastCalledWith(staff, "pine", expect.any(Date), expect.objectContaining({ includePast: true, includeCancelled: false }));
    mocks.visible.mockResolvedValue(["clubs"]);
    await render({ q: "pine", past: "1", cancelled: "1" });
    expect(mocks.search).toHaveBeenLastCalledWith(staff, "pine", expect.any(Date), expect.objectContaining({ includePast: false, includeCancelled: false }));
  });

  it("keeps the checked state, and the choices ride along on the chips and pages", async () => {
    mocks.visible.mockResolvedValue(["members", "attendees"]);
    const html = await render({ q: "pine", past: "1", cancelled: "1", type: "members" });
    expect(html).toMatch(/name="past"[^>]*checked|checked[^>]*name="past"/);
    expect(html).toContain("past=1");
    expect(html).toContain("cancelled=1");
    expect(html).toMatch(/<input[^>]*name="type"[^>]*value="members"|<input[^>]*value="members"[^>]*name="type"/);
  });
});

describe("paging", () => {
  it("reads page 2 of one group from row 25 and links Previous to page 1 and Next to page 3", async () => {
    mocks.search.mockResolvedValue(withClubs(25, true));
    const html = await render({ q: "synth", type: "clubs", page: "2" });
    expect(mocks.search).toHaveBeenCalledWith(staff, "synth", expect.any(Date), expect.objectContaining({ paging: { offset: 25, limit: 25 } }));
    expect(html).toContain("Showing 26–50");
    expect(html).toContain('rel="prev" href="/search?q=synth&amp;type=clubs"');
    expect(html).toContain('rel="next" href="/search?q=synth&amp;type=clubs&amp;page=3"');
  });

  it("has no Next link on the last page", async () => {
    mocks.search.mockResolvedValue(withClubs(7, false));
    const html = await render({ q: "synth", type: "clubs", page: "2" });
    expect(html).toContain("Showing 26–32");
    expect(html).not.toContain('rel="next"');
  });

  it("All shows up to five of each group and a Show all link to that group only when more match", async () => {
    mocks.search.mockResolvedValue(withClubs(5, true));
    const html = await render({ q: "synth" });
    expect(mocks.search).toHaveBeenCalledWith(staff, "synth", expect.any(Date), expect.objectContaining({ paging: { offset: 0, limit: 5 } }));
    expect(html).toContain("Show all clubs");
    expect(html).toContain('href="/search?q=synth&amp;type=clubs"');
    expect(html).not.toContain('rel="next"');
    mocks.search.mockResolvedValue(withClubs(2, false));
    expect(await render({ q: "synth" })).not.toContain("Show all");
  });

  it("ignores a page number under All, and a bad one under a group", async () => {
    await render({ q: "synth", page: "3" });
    expect(mocks.search).toHaveBeenLastCalledWith(staff, "synth", expect.any(Date), expect.objectContaining({ paging: { offset: 0, limit: 5 } }));
    await render({ q: "synth", type: "clubs", page: "abc" });
    expect(mocks.search).toHaveBeenLastCalledWith(staff, "synth", expect.any(Date), expect.objectContaining({ paging: { offset: 0, limit: 25 } }));
  });

  it("stops offering Next at the page limit and says why", () => {
    const state = resolveStaffSearchPage({ q: "synth", type: "clubs", page: "20" }, ["clubs"]);
    const links = staffSearchPagerLinks(state, true);
    expect(links.next).toBeNull();
    expect(links.atLimit).toBe(true);
    expect(links.previous).toBe("/search?q=synth&type=clubs&page=19");
    expect(staffSearchPagerLinks(resolveStaffSearchPage({ q: "synth", type: "clubs", page: "3" }, ["clubs"]), true).next).toBe("/search?q=synth&type=clubs&page=4");
  });

  it("a chip goes back to page 1 with the same words", () => {
    const state = resolveStaffSearchPage({ q: "synth camp", type: "clubs", page: "4", past: "1" }, ["clubs", "members"]);
    expect(staffSearchChipHref(state, "members")).toBe("/search?q=synth+camp&type=members&past=1");
    expect(staffSearchChipHref(state, null)).toBe("/search?q=synth+camp&past=1");
    expect(staffSearchPageHref({ query: "" })).toBe("/search");
  });
});

describe("words", () => {
  it("with no words, shows the search box and reads nothing", async () => {
    const html = await render({});
    expect(html).toContain('type="search"');
    expect(html).toContain("to search.");
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.rateLimit).not.toHaveBeenCalled();
  });

  it("says in plain words when the words are too short for club members and attendees", async () => {
    mocks.visible.mockResolvedValue(["members", "attendees", "clubs"]);
    const html = await render({ q: "ab" });
    expect(html).toContain("Type at least 3 letters to search club members and attendees.");
    mocks.visible.mockResolvedValue(["attendees", "clubs"]);
    expect(await render({ q: "ab" })).toContain("Type at least 3 letters to search attendees.");
    mocks.visible.mockResolvedValue(["clubs"]);
    expect(await render({ q: "ab" })).not.toContain("Type at least 3 letters");
  });

  it("applies the same minimums as the header search for each group", () => {
    expect(staffSearchShortWordNotes("ab", ["members", "attendees"])).toEqual(["Type at least 3 letters to search club members and attendees."]);
    expect(staffSearchShortWordNotes("abc", ["members", "attendees"])).toEqual([]);
    // One short word beside a long one only narrows the search (S11).
    expect(staffSearchShortWordNotes("ab pine", ["members", "attendees"])).toEqual([]);
    // Money: a name needs 3 letters, or every word must be 4 or more characters (an invoice number start).
    expect(staffSearchShortWordNotes("ab", ["money"])).toHaveLength(1);
    expect(staffSearchShortWordNotes("SC27", ["money"])).toEqual([]);
    // Only the groups on this page are mentioned.
    expect(staffSearchShortWordNotes("ab", ["members"])).toEqual(["Type at least 3 letters to search club members."]);
    expect(staffSearchShortWordNotes("ab", ["clubs", "events"])).toEqual([]);
    expect(staffSearchShortWordNotes("", ["members"])).toEqual([]);
  });

  it("a page past the last says there are no more results and links back to page 1", async () => {
    const html = await render({ q: "synth", type: "clubs", page: "4" });
    expect(html).toContain("No more results.");
    expect(html).toContain('href="/search?q=synth&amp;type=clubs"');
    expect(html).not.toContain("Nothing matches");
    expect(await render({ q: "synth", type: "clubs" })).toContain("Nothing matches");
  });

  it("says nothing matches, without calling it an error", async () => {
    const html = await render({ q: "zzzz" });
    expect(html).toContain("Nothing matches");
  });

  it("says so, and reads nothing, when the account is searching too fast", async () => {
    mocks.rateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    const html = await render({ q: "synth" });
    expect(html).toContain("Too many searches");
    expect(mocks.search).not.toHaveBeenCalled();
  });
});

describe("rows", () => {
  it("shows the dropdown's own rows: label, description and link, and the sr-only kind", async () => {
    mocks.search.mockResolvedValue(withClubs(1, false));
    const html = await render({ q: "synth" });
    expect(html).toContain("Synth Club 0");
    expect(html).toContain("Synthville");
    expect(html).toContain('href="/admin/organizations/c_0/club"');
    expect(html).toContain('class="sr-only"');
  });
});

describe("Pages (the header search's own pages and tasks)", () => {
  const sysadminContext = { isSystemAdmin: true, selectedEventId: "", permissions: [], clubOversight: false, clubEvent: false, clubFormsAccess: true };
  const plainContext = { isSystemAdmin: false, selectedEventId: "", permissions: [], clubOversight: false, clubEvent: false, clubFormsAccess: false };

  it("lists the same pages as the dropdown model for the same context, best first", () => {
    const destinations = buildSearchDestinations(sysadminContext);
    for (const query of ["clubs", "events", "calendar", "forms"]) {
      const dropdown = searchDestinations(destinations, query).filter((item) => item.scope !== "Help");
      const full = matchStaffSearchPages(destinations, query).filter((item) => item.scope !== "Help");
      expect(full.length, query).toBeGreaterThanOrEqual(dropdown.length);
      expect(full.slice(0, dropdown.length).map((item) => item.key), query).toEqual(dropdown.map((item) => item.key));
    }
  });

  it("never lists a page the viewer's menus hide", () => {
    const destinations = buildSearchDestinations(plainContext);
    const allowed = new Set(destinations.map((item) => item.key));
    const adminOnly = new Set(buildSearchDestinations(sysadminContext).filter((item) => !allowed.has(item.key)).map((item) => item.href));
    expect(adminOnly.size).toBeGreaterThan(0);
    for (const query of ["clubs", "events", "calendar", "forms", "people"]) {
      for (const found of matchStaffSearchPages(destinations, query)) {
        expect(allowed.has(found.key), found.key).toBe(true);
        expect(adminOnly.has(found.href) && !destinations.some((item) => item.href === found.href), found.href).toBe(false);
      }
    }
  });

  it("is searched under All and under the Pages chip, never under a record chip, and comes first", async () => {
    const destinations = buildSearchDestinations(sysadminContext);
    mocks.destinations.mockResolvedValue(destinations);
    mocks.search.mockResolvedValue(withClubs(2, false));
    const all = await render({ q: "clubs" });
    expect(mocks.destinations).toHaveBeenCalledWith(staff, null);
    expect(all.indexOf('id="search-group-pages"')).toBeGreaterThan(-1);
    expect(all.indexOf('id="search-group-pages"')).toBeLessThan(all.indexOf('id="search-group-clubs"'));
    mocks.destinations.mockClear();
    mocks.search.mockClear();
    const only = await render({ q: "clubs", type: "pages", event: "evt_synth" });
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.destinations).toHaveBeenCalledWith(staff, "evt_synth");
    expect(only).toContain('id="search-group-pages"');
    expect(only).toContain("evt_synth");
    mocks.destinations.mockClear();
    await render({ q: "clubs", type: "clubs" });
    expect(mocks.destinations).not.toHaveBeenCalled();
  });

  it("pages like the other groups: the dropdown's five under All with Show all, 25 under the chip", async () => {
    const destinations = buildSearchDestinations(sysadminContext);
    mocks.destinations.mockResolvedValue(destinations);
    const all = await render({ q: "event" });
    expect(all).toContain("Show all pages");
    const filtered = await render({ q: "event", type: "pages" });
    expect(filtered.match(/class="_card_/g)?.length).toBeGreaterThan(5);
  });
});
