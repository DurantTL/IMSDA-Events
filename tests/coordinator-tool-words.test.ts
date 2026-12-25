import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The wording on the coordinator tool pages and the scoring workspace, with synthetic data. */
const mocks = vi.hoisted(() => ({ limit: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); }, useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/modules/organizations/area-coordinators", () => ({
  areaCoordinatorMinistryLimit: mocks.limit,
  currentAreaCoordinator: async () => ({ id: "acct-1" }),
  currentAreaCoordinatorViewer: async () => ({ kind: "ATTENDEE", accountId: "acct-1" }),
  currentAreaCoordinatorViewerActive: async () => true,
}));
vi.mock("@/modules/event-modules/scoped-toggle", () => ({ assertScopedToggleAllowed: async () => {}, requireAreaCoordinatorToggleActor: async () => ({ kind: "area-coordinator", accountId: "acct-1" }) }));
vi.mock("@/modules/baptism-follow-up/follow-up", () => ({ recordBaptismListViewed: async () => {} }));
vi.mock("@/modules/baptism-follow-up/settings", () => ({
  BaptismFollowUpError: class extends Error {},
  loadBaptismFollowUpPage: async () => ({ eventName: "Test Camporee", enabled: true, canSetLeads: false, hasLead: true, leadEmails: [], clubs: [] }),
}));
vi.mock("@/components/event-scoring-results-view", () => ({ EventScoringResultsView: () => null }));
vi.mock("@/components/baptism-follow-up-switch", () => ({ BaptismFollowUpSwitch: () => null }));
vi.mock("@/components/club-report-column-builder", () => ({ ClubReportColumnBuilder: () => null }));
vi.mock("@/modules/event-locations/filter", () => ({ resolveLocationFilter: async () => ({ locations: [] }) }));
vi.mock("@/modules/reporting/club-report-export", () => ({
  ClubReportError: class extends Error {},
  listClubReportLayouts: async () => [],
  listRegisteredClubs: async () => [],
  requireCoordinatorClubEvent: async () => ({ name: "Test Camporee" }),
}));

import BaptismPage from "@/app/(public)/account/(portal)/area-clubs/events/[eventId]/baptism-follow-up/page";
import ReportPage from "@/app/(public)/account/(portal)/area-clubs/events/[eventId]/report/page";
import { EventScoringWorkspace } from "@/components/event-scoring-workspace";

const params = { params: Promise.resolve({ eventId: "event-1" }) };

beforeEach(() => mocks.limit.mockReset());

describe("the words about a coordinator's ministries", () => {
  it.each([["Baptism follow-up", BaptismPage], ["attendee report", ReportPage]] as const)("appear on the %s page for a one-ministry grant only", async (_name, page) => {
    mocks.limit.mockResolvedValue(["PATHFINDER"]);
    expect(renderToStaticMarkup(await page(params))).toContain("of your ministries");
    mocks.limit.mockResolvedValue(null);
    expect(renderToStaticMarkup(await page(params))).not.toContain("your ministries");
  });
});

describe("a scored event a coordinator cannot change", () => {
  it("says that scores can be entered and staff edit or remove it", () => {
    const initial = {
      eventName: "Test Camporee", enabled: true, publishedAt: null, otherClubsHidden: true, entries: [], clubs: [], people: [], results: { events: [], clubs: [], trophies: 0, ribbonsTotal: 0, ribbonCounts: [], rankings: [] },
      capabilities: { canSwitch: false, canDefine: true, canEnter: true, canPublish: false, canCorrectAfterPublish: false },
      scoredEvents: [{ id: "race", name: "Race", kind: "CLUB", unit: "POINTS", higherWins: true, ribbonMode: "PLACES", ribbonPlaces: 3, ribbonBands: [], inspectionKind: null, scoreCount: 1, canChange: false }],
    };
    const html = renderToStaticMarkup(createElement(EventScoringWorkspace, { endpoint: "/api/test", initial: initial as never }));
    expect(html).toContain("You can enter scores here. Staff edit or remove this one because it holds other clubs&#x27; scores.");
  });
});

describe("saving a Monthly Record", () => {
  it("loads the staff page again, so its review panel shows the saved record", () => {
    expect(readFileSync("components/club-report-form.tsx", "utf8")).toContain('if (variant === "staff" || returnedOnly !== undefined || returnedText) router.refresh();');
  });
});
