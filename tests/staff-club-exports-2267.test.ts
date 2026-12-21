import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Conference staff club exports (#2267): only a system administrator, Clubs Administrator or Youth Admin may build the
 * Monthly Records and roster exports over every club; everyone else is refused before anything is read; every
 * download is audited as a staff export; the roster column list stays the coordinator's closed list. Synthetic data.
 */
const mocks = vi.hoisted(() => ({
  clubsGrant: vi.fn(),
  youthGrant: vi.fn(),
  orgFindMany: vi.fn(),
  reportFindMany: vi.fn(),
  getCurrentSession: vi.fn(),
  rejectCrossOriginRequest: vi.fn(),
  writeAuditLog: vi.fn(),
  listRoster: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    clubsAdministratorGrant: { findFirst: mocks.clubsGrant },
    youthAdministratorGrant: { findFirst: mocks.youthGrant },
    organization: { findMany: mocks.orgFindMany },
    clubMonthlyReport: { findMany: mocks.reportFindMany },
    clubYearStanding: { findMany: async () => [] },
    clubRosterMember: { groupBy: async () => [] },
    clubDirectorGrant: { findMany: async () => [] },
    clubEventPointAward: { findMany: async () => [] },
  }),
}));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/club-rosters/repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/club-rosters/repository")>()),
  listRoster: mocks.listRoster,
}));
vi.mock("@/modules/background-checks/repository", () => ({ clubRosterComplianceStatuses: vi.fn(async () => ({ statuses: {} })) }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${path};307;` }); } }));
vi.mock("@/modules/access/login-redirect", () => ({ staffLoginRedirectPath: async () => "/login" }));
vi.mock("@/modules/organizations/area-coordinators", () => ({ listClubsForArea: async () => [] }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));

import * as recordsRoute from "@/app/api/admin/club-reports/records-export/route";
import * as rosterRoute from "@/app/api/admin/club-reports/roster-export/route";
import { COORDINATOR_ROSTER_EXPORT_COLUMN_KEYS } from "@/modules/club-rosters/coordinator-export-columns";
import { staffClubExportMarks } from "@/modules/organizations/access";
import RosterPage from "@/app/(workspace)/admin/clubs/roster-export/page";
import RecordsPage from "@/app/(workspace)/admin/clubs/records-export/page";
import { adminBackLink } from "@/components/admin-section-nav";
import { staffPlaceFor } from "@/components/staff-areas";

const NOW = new Date("2026-11-20T18:00:00Z");
const dbClubs = [
  { id: "club-a", name: "Synthetic Eagles", city: "Testville", parentOrganization: { name: "First Synthetic Church", city: null }, createdAt: new Date("2020-01-01"), newClubApplicationCreated: null },
];

function post(route: { POST: (request: Request) => Promise<Response> }, name: string, body: Record<string, unknown>) {
  return route.POST(new Request(`https://events.imsda.test/api/admin/club-reports/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://events.imsda.test" },
    body: JSON.stringify(body),
  }));
}

function signIn(role: "SYSTEM_ADMIN" | "clubs" | "youth" | "none") {
  mocks.getCurrentSession.mockResolvedValue({ user: { id: "staff-1", globalRole: role === "SYSTEM_ADMIN" ? "SYSTEM_ADMIN" : "STAFF" } });
  mocks.clubsGrant.mockResolvedValue(role === "clubs" ? { id: "g1" } : null);
  mocks.youthGrant.mockResolvedValue(role === "youth" ? { id: "g2" } : null);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.writeAuditLog.mockResolvedValue({});
  mocks.orgFindMany.mockResolvedValue(dbClubs);
  mocks.reportFindMany.mockResolvedValue([]);
  mocks.listRoster.mockResolvedValue([]);
});
afterEach(() => vi.useRealTimers());

describe("who may use the staff club exports (#2267)", () => {
  it("answers 401 with no session and reads nothing", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    expect((await post(recordsRoute, "records-export", { columns: ["club"], clubs: "all" })).status).toBe(401);
    expect((await post(rosterRoute, "roster-export", { columns: ["club"], clubs: "all" })).status).toBe(401);
    expect(mocks.orgFindMany).not.toHaveBeenCalled();
  });

  it("answers 403 to staff with none of the three roles and reads nothing", async () => {
    signIn("none");
    expect((await post(recordsRoute, "records-export", { columns: ["club"], clubs: "all" })).status).toBe(403);
    expect((await post(rosterRoute, "roster-export", { columns: ["club"], clubs: "all" })).status).toBe(403);
    expect(mocks.orgFindMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it.each([["SYSTEM_ADMIN" as const], ["clubs" as const], ["youth" as const]])("lets %s build both exports", async (role) => {
    signIn(role);
    expect((await post(recordsRoute, "records-export", { columns: ["club"], clubs: "all" })).status).toBe(200);
    expect((await post(rosterRoute, "roster-export", { columns: ["club"], clubs: "all" })).status).toBe(200);
  });

  it("labels the role for the audit marks", async () => {
    expect(await staffClubExportMarks({ id: "u", globalRole: "SYSTEM_ADMIN" })).toEqual({});
    signIn("clubs");
    expect(await staffClubExportMarks({ id: "u", globalRole: "STAFF" })).toEqual({ viaClubsAdministrator: true });
    signIn("youth");
    expect(await staffClubExportMarks({ id: "u", globalRole: "STAFF" })).toEqual({ viaYouthAdministrator: true });
    signIn("none");
    expect(await staffClubExportMarks({ id: "u", globalRole: "STAFF" })).toBeNull();
  });
});

describe("audit and limits (#2267)", () => {
  it("audits a Monthly Records download as a staff export, and a preview not at all", async () => {
    signIn("youth");
    await post(recordsRoute, "records-export", { columns: ["club"], clubs: "all", preview: true });
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    const response = await post(recordsRoute, "records-export", { columns: ["club"], clubs: "all" });
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      actorUserId: "staff-1",
      action: "CLUB_RECORDS_STAFF_EXPORTED",
      metadata: expect.objectContaining({ actorRole: "YOUTH_ADMINISTRATOR", clubs: "all", columns: ["club"] }),
    }));
  });

  it("audits every roster preview and download as a staff export", async () => {
    signIn("clubs");
    await post(rosterRoute, "roster-export", { columns: ["club", "firstName"], clubs: "all", preview: true });
    await post(rosterRoute, "roster-export", { columns: ["club", "firstName"], clubs: "all" });
    expect(mocks.writeAuditLog.mock.calls.map(([entry]) => entry.action)).toEqual(["CLUB_ROSTER_STAFF_EXPORT_PREVIEWED", "CLUB_ROSTER_STAFF_EXPORTED"]);
    expect(mocks.writeAuditLog.mock.calls[1]![0].metadata).toMatchObject({ actorRole: "CLUBS_ADMINISTRATOR" });
    expect(mocks.writeAuditLog.mock.calls[1]![0].metadata).not.toHaveProperty("actAsId");
  });

  it("refuses a column outside the coordinator's closed lists with a 400", async () => {
    signIn("SYSTEM_ADMIN");
    expect((await post(rosterRoute, "roster-export", { columns: ["birthDate"], clubs: "all" })).status).toBe(400);
    expect((await post(recordsRoute, "records-export", { columns: ["members"], clubs: "all" })).status).toBe(400);
    expect(COORDINATOR_ROSTER_EXPORT_COLUMN_KEYS).not.toContain("birthDate");
  });

  it("refuses a cross-origin post before checking anything", async () => {
    mocks.rejectCrossOriginRequest.mockReturnValue(new Response(null, { status: 403 }));
    expect((await post(recordsRoute, "records-export", { columns: ["club"], clubs: "all" })).status).toBe(403);
    expect(mocks.getCurrentSession).not.toHaveBeenCalled();
  });
});

describe("Sterling status stays with system administrators (#2267)", () => {
  it.each([["clubs" as const], ["youth" as const]])("refuses the Sterling column for %s with a 400", async (role) => {
    signIn(role);
    const response = await post(rosterRoute, "roster-export", { columns: ["club", "sterling"], clubs: "all" });
    expect(response.status).toBe(400);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("lets a system administrator export it", async () => {
    signIn("SYSTEM_ADMIN");
    expect((await post(rosterRoute, "roster-export", { columns: ["club", "sterling"], clubs: "all" })).status).toBe(200);
  });
});

describe("where the export pages sit (#2267)", () => {
  it("puts the export pages under Club summary, or the Youth directory when opened from it", () => {
    expect(staffPlaceFor("/admin/clubs/roster-export")).toMatchObject({ area: "clubs", tab: "club-summary" });
    expect(staffPlaceFor("/admin/clubs/records-export")).toMatchObject({ area: "clubs", tab: "club-summary" });
    const fromYouth = { get: (name: string) => (name === "from" ? "youth" : null) };
    expect(staffPlaceFor("/admin/clubs/roster-export", fromYouth)).toMatchObject({ area: "clubs", tab: "youth-directory" });
  });

  it("keeps the default Back link for the Club summary", () => {
    expect(adminBackLink("clubs", "/admin/clubs/roster-export")).toEqual({ href: "/admin/clubs/summary", label: "Back to Club summary" });
  });
});

describe("the export pages", () => {
  async function render(page: "roster-export" | "records-export", role: "none" | "youth" | "clubs") {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "staff-1", globalRole: "STAFF" } });
    mocks.clubsGrant.mockResolvedValue(role === "clubs" ? { id: "g1" } : null);
    mocks.youthGrant.mockResolvedValue(role === "youth" ? { id: "g2" } : null);
    const Page = page === "roster-export" ? RosterPage : RecordsPage;
    return Page({ searchParams: Promise.resolve({}) });
  }

  it.each(["roster-export" as const, "records-export" as const])("sends other staff on %s to no-access", async (page) => {
    await expect(render(page, "none")).rejects.toMatchObject({ digest: expect.stringContaining("/no-access") });
  });

  it("gives a Youth Admin a Back link to the Youth directory and a Clubs Administrator none of their own", async () => {
    const youth = await render("roster-export", "youth");
    const header = youth.props.children[0];
    expect(header.props.back).toEqual({ href: "/admin/youth", label: "Back to Youth directory" });
    const builder = youth.props.children[2];
    expect(builder.props.coordinator.excludeColumns).toEqual(["sterling"]);
    const clubs = await render("roster-export", "clubs");
    expect(clubs.props.children[0].props.back).toBeUndefined();
  });
});
