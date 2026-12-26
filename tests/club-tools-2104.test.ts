import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  enabled: [] as string[],
  prisma: {
    clubCalendarItem: { findFirst: vi.fn() },
    clubMessage: { findFirst: vi.fn() },
    clubUnit: { findMany: vi.fn() },
    clubRosterMember: { count: vi.fn() },
    clubCertificate: { count: vi.fn() },
    masterGuideCandidate: { count: vi.fn() },
    clubEquipmentItem: { count: vi.fn() },
    clubEquipmentLoan: { count: vi.fn() },
    clubScoringItem: { count: vi.fn() },
    clubUnitScore: { findMany: vi.fn() },
    clubDocument: { aggregate: vi.fn() },
    clubQuiz: { count: vi.fn() },
  },
  health: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/club-features/repository", () => ({ listEnabledClubFeatures: async () => mocks.enabled }));
vi.mock("@/modules/club-features/roster-health", () => ({ loadRosterHealthCounts: mocks.health }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => createElement("a", { href, ...rest }, children) }));

import { ClubTools } from "@/components/club-tools";
import { CLUB_OPTIONAL_FEATURE_KEYS, clubFeatureSwitchId, type ClubOptionalFeatureKey } from "@/modules/club-features/domain";
import { clubToolPaths, clubToolRoleAllows, clubToolSearchPages, clubToolsAvailableToTurnOn, clubToolsOnForRole, clubToolsTabVisible } from "@/modules/club-features/tools";
import { loadClubTools } from "@/modules/club-features/tools-repository";
import { clubPortalNavItems, clubShellNavigation } from "@/modules/club-rosters/portal-nav";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

/** Club tools tab (#2104). Synthetic ids only. */
const base = "/account/clubs/club-1";
const director = clubCapabilities("DIRECTOR");
const registrar = clubCapabilities("REGISTRAR");
const reporter = clubCapabilities("REPORTER");
const labels = (items: { label: string }[]) => items.map((item) => item.label);
const navLabels = (role: "DIRECTOR" | "REGISTRAR", clubTools: boolean) =>
  labels(clubShellNavigation(clubPortalNavItems({ base, role, capabilities: clubCapabilities(role), clubTools })));

describe("the Club tools tab in the menu", () => {
  it("is not there by default, when no feature is on", () => {
    expect(clubToolsTabVisible([], director)).toBe(false);
    expect(navLabels("DIRECTOR", clubToolsTabVisible([], director))).not.toContain("Club tools");
  });

  it("is hidden when features are on but the role can open none of them", () => {
    // A registrar cannot open units, messages, letters, certificates, training, Master Guide or roster health.
    expect(clubToolsTabVisible(["club-units", "club-messages", "master-guide-tracking", "roster-health-flags"], registrar)).toBe(false);
    expect(clubToolsTabVisible(["club-units"], reporter)).toBe(false);
  });

  it("shows when the role can open at least one turned-on feature", () => {
    expect(clubToolsTabVisible(["club-units", "roster-charts"], registrar)).toBe(true);
    expect(clubToolsTabVisible(["club-calendar"], registrar)).toBe(true);
    expect(clubToolsTabVisible(["club-units"], director)).toBe(true);
  });

  it("sits after Orders and before Club settings", () => {
    const list = navLabels("DIRECTOR", true);
    expect(list.indexOf("Club tools")).toBe(list.indexOf("Orders") + 1);
    expect(list.indexOf("Club tools")).toBeLessThan(list.indexOf("Club settings"));
    expect(clubPortalNavItems({ base, role: "DIRECTOR", capabilities: director, clubTools: true }).find((item) => item.label === "Club tools")?.href).toBe(`${base}/tools`);
  });

  it("leaves the menu unchanged when it is off", () => {
    expect(navLabels("DIRECTOR", false)).toEqual(["Home", "Roster", "Events", "Records", "Orders", "Club settings"]);
  });
});

describe("each tile follows the feature page's own role rule", () => {
  it("lets a director open every feature", () => {
    for (const key of CLUB_OPTIONAL_FEATURE_KEYS) expect(clubToolRoleAllows(key, director), key).toBe(true);
  });

  it("lets a registrar open only the charts, the calendar and requirement tracking (the Honors page's roles)", () => {
    const allowed = CLUB_OPTIONAL_FEATURE_KEYS.filter((key) => clubToolRoleAllows(key, registrar));
    expect(allowed.sort()).toEqual(["club-calendar", "requirement-tracking", "roster-charts"]);
  });

  // A reporter can pass the calendar rule, but has no roster, so the layout never shows them the tab; this is only the rule.
  it("passes only the calendar rule for a reporter's capabilities", () => {
    expect(CLUB_OPTIONAL_FEATURE_KEYS.filter((key) => clubToolRoleAllows(key, reporter))).toEqual(["club-calendar"]);
  });

  it("lists turned-on features only, and only those the role can open", () => {
    expect(clubToolsOnForRole(["roster-charts", "club-units", "club-calendar"], registrar)).toEqual(["roster-charts", "club-calendar"]);
    expect(clubToolsOnForRole([], director)).toEqual([]);
  });

  it("needs the roster unlock rule for messages, like the page", () => {
    expect(clubToolRoleAllows("club-messages", { ...director, guardians: false })).toBe(false);
  });
});

describe("the Available to turn on section", () => {
  it("is for the director and deputy only, and lists the features that are off", () => {
    expect(clubToolsAvailableToTurnOn(["club-units"], director)).toEqual(CLUB_OPTIONAL_FEATURE_KEYS.filter((key) => key !== "club-units"));
    expect(clubToolsAvailableToTurnOn(["club-units"], clubCapabilities("DEPUTY")).length).toBe(CLUB_OPTIONAL_FEATURE_KEYS.length - 1);
    expect(clubToolsAvailableToTurnOn([], registrar)).toEqual([]);
    expect(clubToolsAvailableToTurnOn([], reporter)).toEqual([]);
  });
});

describe("the club search", () => {
  it("finds Club tools and the turned-on feature pages the role can open, nothing else", () => {
    const pages = clubToolSearchPages(base, ["club-units", "roster-charts"], registrar);
    expect(pages).toEqual([
      { href: `${base}/tools`, label: "Club tools" },
      { href: `${base}/charts`, label: "Roster charts", parent: "Club tools" },
    ]);
  });

  it("finds nothing when no feature is on or the role can open none", () => {
    expect(clubToolSearchPages(base, [], director)).toEqual([]);
    expect(clubToolSearchPages(base, ["club-units"], registrar)).toEqual([]);
  });

  it("does not add a feature that is off", () => {
    const hrefs = clubToolSearchPages(base, ["club-calendar"], director).map((page) => page.href);
    expect(hrefs).toEqual([`${base}/tools`, `${base}/calendar`]);
    expect(hrefs).not.toContain(`${base}/units`);
  });
});

describe("the page's data", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.enabled = [];
    mocks.prisma.clubCalendarItem.findFirst.mockResolvedValue({ kind: "MEETING", date: "2026-12-12" });
    mocks.prisma.clubMessage.findFirst.mockResolvedValue(null);
    mocks.prisma.clubUnit.findMany.mockResolvedValue([{ id: "u1" }, { id: "u2" }]);
    mocks.prisma.clubRosterMember.count.mockResolvedValue(3);
    mocks.prisma.clubCertificate.count.mockResolvedValue(4);
    mocks.prisma.clubEquipmentItem.count.mockResolvedValue(5);
    mocks.prisma.clubEquipmentLoan.count.mockResolvedValue(1);
    mocks.prisma.clubScoringItem.count.mockResolvedValue(3);
    mocks.prisma.clubUnitScore.findMany.mockResolvedValue([{ meetingNoteId: "n1" }, { meetingNoteId: "n2" }]);
    mocks.prisma.clubDocument.aggregate.mockResolvedValue({ _count: { _all: 2 }, _sum: { byteSize: 3 * 1024 * 1024 } });
    mocks.prisma.clubQuiz.count.mockResolvedValue(3);
    mocks.prisma.masterGuideCandidate.count.mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    mocks.health.mockResolvedValue({ counts: { flagged: 2, people: 9 }, notChecked: [] });
  });

  it("gives a director a tile and status for each turned-on feature, and the rest as available", async () => {
    mocks.enabled = ["club-calendar", "club-units", "club-messages", "completion-certificates", "master-guide-tracking", "roster-health-flags", "club-equipment", "club-unit-scoring", "club-documents", "club-quizzes"];
    const view = await loadClubTools("club-1", director);
    const status = Object.fromEntries(view.on.map((tile) => [tile.key, tile.status]));
    expect(status["club-calendar"]).toBe("Next: Meeting on Dec 12, 2026");
    expect(status["club-units"]).toBe("2 units, 3 not placed");
    expect(status["club-messages"]).toBe("Nothing sent yet");
    expect(status["completion-certificates"]).toBe("4 printed so far");
    expect(status["master-guide-tracking"]).toBe("2 candidates, 1 waiting for the Area Coordinator");
    expect(status["roster-health-flags"]).toBe("2 of 9 people flagged");
    expect(status["club-equipment"]).toBe("5 items, 1 overdue");
    expect(status["club-unit-scoring"]).toBe("3 scoring items, 2 meetings scored this year");
    expect(status["club-documents"]).toBe("2 files, 3 MB used");
    expect(status["club-quizzes"]).toBe("3 quizzes");
    expect(view.available.sort()).toEqual((["card-payments", "club-courses", "club-ledger", "fill-in-letters", "requirement-tracking", "roster-charts", "staff-training-records"] as ClubOptionalFeatureKey[]).sort());
  });

  it("reads nothing for a tile the role cannot open, and shows a registrar no available section", async () => {
    mocks.enabled = ["club-units", "roster-charts", "club-calendar"];
    const view = await loadClubTools("club-1", registrar);
    expect(view.on.map((tile) => tile.key)).toEqual(["roster-charts", "club-calendar"]);
    expect(view.available).toEqual([]);
    expect(mocks.prisma.clubUnit.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.clubRosterMember.count).not.toHaveBeenCalled();
  });

  it("leaves a status off, keeping the tile, when it cannot be read", async () => {
    mocks.enabled = ["club-units"];
    mocks.prisma.clubUnit.findMany.mockRejectedValue(new Error("database unavailable"));
    const view = await loadClubTools("club-1", director);
    expect(view.on).toEqual([{ key: "club-units", status: null }]);
  });

  it("leaves the roster health status off when the viewer's counts are not allowed", async () => {
    mocks.enabled = ["roster-health-flags"];
    mocks.health.mockResolvedValue(null);
    expect((await loadClubTools("club-1", director)).on[0]?.status).toBeNull();
  });
});

describe("the page body", () => {
  const html = (view: Parameters<typeof ClubTools>[0]["view"]) => renderToStaticMarkup(createElement(ClubTools, { base, view }));

  it("links each turned-on tile to its page and each available tile to its switch in Club settings", () => {
    const out = html({ on: [{ key: "club-units", status: "2 units, 3 not placed" }], available: ["club-messages"] });
    expect(out).toContain(`href="${base}/${clubToolPaths["club-units"]}"`);
    expect(out).toContain("2 units, 3 not placed");
    expect(out).toContain(`href="${base}/club-info#${clubFeatureSwitchId("club-messages")}"`);
    expect(out).toContain("Available to turn on");
  });

  it("leaves out the available section when there is none, and a status that is null", () => {
    const out = html({ on: [{ key: "roster-charts", status: null }], available: [] });
    expect(out).not.toContain("Available to turn on");
    expect(out).toContain("Roster charts");
  });
});

describe("wiring", () => {
  const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");

  it("gives Club settings a switch for each tile link to land on", () => {
    expect(read("components/club-optional-features.tsx")).toContain("id={clubFeatureSwitchId(key)}");
  });

  it("feeds the layout's tab and search from the role-filtered helpers", () => {
    const layout = read("app/(public)/account/(portal)/clubs/[organizationId]/layout.tsx");
    expect(layout).toContain("clubToolsTabVisible(enabledFeatures, access.capabilities)");
    expect(layout).toContain("clubToolSearchPages(base, enabledFeatures, access.capabilities)");
  });

  it("makes the page ask the roster gate and turns away a role with no tile", () => {
    const page = read("app/(public)/account/(portal)/clubs/[organizationId]/tools/page.tsx");
    expect(page).toContain("getRosterAccessStateForPage");
    expect(page).toContain("if (view.on.length === 0) notFound();");
  });
});
