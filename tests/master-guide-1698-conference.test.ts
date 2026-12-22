import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The last step of Master Guide tracking and the investiture list (#1698): who may approve for the conference and open or
 * export the list, through the real routes and access check (only the sign-in, the role lookup, the database, the rate limit
 * and the audit writer are stubbed), the order of the steps, the audit entries and the CSV. Synthetic data only.
 */

const mocks = vi.hoisted(() => {
  const prisma = {
    $transaction: vi.fn(),
    organization: { findUnique: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn() },
    masterGuideCandidate: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  };
  return {
    prisma,
    writeAuditLog: vi.fn(),
    getCurrentSession: vi.fn(),
    isActiveClubsAdministrator: vi.fn(),
    isActiveYouthAdministrator: vi.fn(),
    currentAreaCoordinator: vi.fn(),
    rateLimit: vi.fn(),
    redirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`); }),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/access/admin-roles", () => ({
  isActiveClubsAdministrator: mocks.isActiveClubsAdministrator,
  isActiveYouthAdministrator: mocks.isActiveYouthAdministrator,
  hasClubsAdministration: async (user: { id: string; globalRole: string | null }) => user.globalRole === "SYSTEM_ADMIN" || mocks.isActiveClubsAdministrator(user.id),
}));
vi.mock("@/modules/access/login-redirect", () => ({ staffLoginRedirectPath: async () => "/login" }));
vi.mock("@/modules/organizations/area-coordinators", () => ({ currentAreaCoordinator: mocks.currentAreaCoordinator, coordinatorMinistriesForAccount: vi.fn() }));
vi.mock("@/modules/rate-limit/service", () => ({ checkMasterGuideWriteRateLimit: mocks.rateLimit }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, notFound: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/modules/club-rosters/home-view", () => ({ yearLabel: (year: string) => year }));

import { POST as approveRoute } from "@/app/api/admin/master-guide/approve/route";
import { GET as exportRoute } from "@/app/api/admin/master-guide/investiture/export/route";
import MasterGuideInvestiturePage from "@/app/(workspace)/admin/clubs/master-guide/page";
import { MasterGuideError } from "@/modules/master-guide/domain";
import {
  INVESTITURE_CSV_HEADER,
  filterInvestiture,
  investitureCsvRows,
  investitureClubYears,
  parseInvestitureFilters,
  parseInvestitureSort,
  sortInvestiture,
  type InvestitureRow,
} from "@/modules/master-guide/investiture-domain";
import { approveForConference, listConferenceApprovalQueue, listInvestitureRows } from "@/modules/master-guide/repository";
import { requireAreaCoordinatorApprover, requireConferenceApprover } from "@/modules/master-guide/access";

const origin = "https://events.imsda.test";
const post = (body: unknown) => new Request(`${origin}/api/admin/master-guide/approve`, {
  method: "POST",
  headers: { origin, "content-type": "application/json" },
  body: JSON.stringify(body),
});
const get = (query = "") => exportRoute(new Request(`${origin}/api/admin/master-guide/investiture/export${query}`));

type Who = { id: string; globalRole: "SYSTEM_ADMIN" | null; clubsAdmin: boolean; youthAdmin: boolean };
const people: Record<string, Who> = {
  systemAdmin: { id: "admin-1", globalRole: "SYSTEM_ADMIN", clubsAdmin: false, youthAdmin: false },
  clubsAdmin: { id: "clubs-1", globalRole: null, clubsAdmin: true, youthAdmin: false },
  youthAdminOnly: { id: "youth-1", globalRole: null, clubsAdmin: false, youthAdmin: true },
  // An active Clubs Administrator who also holds the Youth Admin grant is still a Clubs Administrator.
  clubsAndYouthAdmin: { id: "both-1", globalRole: null, clubsAdmin: true, youthAdmin: true },
  staffNoGrant: { id: "staff-1", globalRole: null, clubsAdmin: false, youthAdmin: false },
};
function as(who: Who | null) {
  mocks.getCurrentSession.mockResolvedValue(who ? { user: { id: who.id, email: `${who.id}@example.test`, displayName: "Synthetic", globalRole: who.globalRole }, sessionId: "s-1" } : { user: null });
  mocks.isActiveClubsAdministrator.mockImplementation(async (id: string) => Object.values(people).some((p) => p.id === id && p.clubsAdmin));
  mocks.isActiveYouthAdministrator.mockImplementation(async (id: string) => Object.values(people).some((p) => p.id === id && p.youthAdmin));
}

const now = new Date("2026-11-12T15:00:00.000Z");
const waiting = (status = "AREA_APPROVED", extra: Record<string, unknown> = {}) => ({
  id: "cand-1", organizationId: "club-1", personId: "person-1", status, organization: { guestEventId: null }, ...extra,
});
const stored = (id: string, name: [string, string], club: string, approvedAt: string, extra: Record<string, unknown> = {}) => ({
  id,
  organizationId: `org-${club}`,
  startedOn: new Date("2025-01-05T00:00:00.000Z"),
  mentorName: "Sam Sample",
  conferenceApprovedAt: new Date(approvedAt),
  person: { firstName: name[0], lastName: name[1] },
  organization: { name: club, clubKind: "PATHFINDER" },
  requirementEdition: "nad-2024",
  requirementRecords: [],
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  mocks.prisma.$transaction.mockImplementation(async (work: (tx: typeof mocks.prisma) => unknown) => work(mocks.prisma));
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
  mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  mocks.prisma.masterGuideCandidate.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.masterGuideCandidate.findUnique.mockResolvedValue(waiting());
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.currentAreaCoordinator.mockResolvedValue(null);
  as(people.systemAdmin!);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("who may approve for the conference and open the investiture list", () => {
  it.each([["a system administrator", "systemAdmin", "SYSTEM_ADMIN"], ["a Clubs Administrator", "clubsAdmin", "CLUBS_ADMINISTRATOR"], ["a Clubs Administrator who is also a Youth Admin", "clubsAndYouthAdmin", "CLUBS_ADMINISTRATOR"]] as const)(
    "lets %s in, with the role named",
    async (_label, key, role) => {
      as(people[key]!);
      await expect(requireConferenceApprover()).resolves.toEqual({ userId: people[key]!.id, role });
    },
  );

  it.each([["a Youth Admin who is not a Clubs Administrator", "youthAdminOnly"], ["staff with no grant", "staffNoGrant"]] as const)("refuses %s with 403", async (_label, key) => {
    as(people[key]!);
    await expect(requireConferenceApprover()).rejects.toMatchObject({ status: 403 });
  });

  it("refuses a signed-out request with 401: a director, a deputy, a director of another club and an Area Coordinator sign in with an attendee account and have no staff session", async () => {
    as(null);
    await expect(requireConferenceApprover()).rejects.toMatchObject({ status: 401 });
  });

  it("gives an Area Coordinator their own approval and nothing here, and the conference approver nothing on the coordinator's side", async () => {
    // A coordinator's approval stays theirs: the staff helper never reads the attendee account.
    mocks.currentAreaCoordinator.mockResolvedValue({ id: "account-area" });
    as(null);
    await expect(requireConferenceApprover()).rejects.toMatchObject({ status: 401 });
    // And a staff approver is not an Area Coordinator.
    as(people.systemAdmin!);
    mocks.currentAreaCoordinator.mockResolvedValue(null);
    await expect(requireAreaCoordinatorApprover()).rejects.toBeInstanceOf(MasterGuideError);
  });

  it.each(["youthAdminOnly", "staffNoGrant"] as const)("keeps the approve route closed to %s: nothing is read or written", async (key) => {
    as(people[key]!);
    const response = await approveRoute(post({ candidateId: "cand-1" }));
    expect(response.status).toBe(403);
    expect(mocks.prisma.masterGuideCandidate.findUnique).not.toHaveBeenCalled();
    expect(mocks.prisma.masterGuideCandidate.updateMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it.each(["youthAdminOnly", "staffNoGrant"] as const)("keeps the export closed to %s: no rows read, no audit entry", async (key) => {
    as(people[key]!);
    expect((await get()).status).toBe(403);
    expect(mocks.prisma.masterGuideCandidate.findMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("sends the page's visitors the same way the other Clubs administration pages do", async () => {
    as(null);
    await expect(MasterGuideInvestiturePage({ searchParams: Promise.resolve({}) })).rejects.toThrow("REDIRECT /login");
    as(people.youthAdminOnly!);
    await expect(MasterGuideInvestiturePage({ searchParams: Promise.resolve({}) })).rejects.toThrow("REDIRECT /no-access");
    as(people.staffNoGrant!);
    await expect(MasterGuideInvestiturePage({ searchParams: Promise.resolve({}) })).rejects.toThrow("REDIRECT /no-access");
    expect(mocks.prisma.masterGuideCandidate.findMany).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin approval before anything is checked", async () => {
    const response = await approveRoute(new Request(`${origin}/api/x`, { method: "POST", headers: { origin: "https://evil.example.test", "content-type": "application/json" }, body: "{}" }));
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(mocks.prisma.masterGuideCandidate.updateMany).not.toHaveBeenCalled();
  });
});

describe("the conference approval", () => {
  const actor = { userId: "admin-1", role: "SYSTEM_ADMIN" as const };

  it("moves approved by the Area Coordinator to approved by the conference, with the approver and an audit entry of ids only", async () => {
    await approveForConference("cand-1", actor, now);
    expect(mocks.prisma.masterGuideCandidate.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: "cand-1", status: "AREA_APPROVED" },
      data: { status: "CONFERENCE_APPROVED", conferenceApprovedAt: now, conferenceApprovedByUserId: "admin-1" },
    });
    const entry = mocks.writeAuditLog.mock.calls[0]![0];
    expect(entry).toMatchObject({
      actorUserId: "admin-1",
      action: "MASTER_GUIDE_CONFERENCE_APPROVED",
      entityType: "MasterGuideCandidate",
      entityId: "cand-1",
      metadata: { organizationId: "club-1", personId: "person-1", fromStatus: "AREA_APPROVED", toStatus: "CONFERENCE_APPROVED", actorRole: "SYSTEM_ADMIN" },
    });
    expect(JSON.stringify(entry)).not.toMatch(/birth|Sample|mentor/i);
  });

  it.each(["IN_PROGRESS", "CLUB_APPROVED", "CONFERENCE_APPROVED"])("cannot skip a step or repeat: a %s candidate is refused and nothing is written", async (status) => {
    mocks.prisma.masterGuideCandidate.findUnique.mockResolvedValue(waiting(status));
    await expect(approveForConference("cand-1", actor, now)).rejects.toMatchObject({ code: "WRONG_STATUS" });
    expect(mocks.prisma.masterGuideCandidate.updateMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses when a concurrent change already moved the candidate, and writes no audit entry", async () => {
    mocks.prisma.masterGuideCandidate.updateMany.mockResolvedValue({ count: 0 });
    await expect(approveForConference("cand-1", actor, now)).rejects.toMatchObject({ code: "WRONG_STATUS" });
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("answers a missing candidate and a visiting guest club as not found", async () => {
    mocks.prisma.masterGuideCandidate.findUnique.mockResolvedValue(null);
    await expect(approveForConference("nope", actor, now)).rejects.toMatchObject({ code: "NOT_FOUND" });
    mocks.prisma.masterGuideCandidate.findUnique.mockResolvedValue(waiting("AREA_APPROVED", { organization: { guestEventId: "event-1" } }));
    await expect(approveForConference("cand-1", actor, now)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.prisma.masterGuideCandidate.updateMany).not.toHaveBeenCalled();
  });

  it("is refused for a club that switched the feature off, and for something that is not a club", async () => {
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    await expect(approveForConference("cand-1", actor, now)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CHURCH", isActive: true });
    await expect(approveForConference("cand-1", actor, now)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.prisma.masterGuideCandidate.updateMany).not.toHaveBeenCalled();
  });

  it("goes through the route for a Clubs Administrator, rate limited and not cached, and refuses a body with extra fields", async () => {
    as(people.clubsAdmin!);
    const ok = await approveRoute(post({ candidateId: "cand-1" }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ actorUserId: "clubs-1", metadata: { actorRole: "CLUBS_ADMINISTRATOR" } });
    mocks.writeAuditLog.mockClear();
    expect((await approveRoute(post({ candidateId: "cand-1", status: "CONFERENCE_APPROVED" }))).status).toBeGreaterThanOrEqual(400);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    mocks.rateLimit.mockResolvedValue({ allowed: false, decisions: [{ policy: "master-guide.write.actor", allowed: false, limit: 60, remaining: 0, count: 61, windowSeconds: 3600, resetAfterSeconds: 60 }] });
    expect((await approveRoute(post({ candidateId: "cand-1" }))).status).toBe(429);
  });

  it("leaves out an inactive club's candidates, since Approve would be refused for them", async () => {
    mocks.prisma.masterGuideCandidate.findMany.mockResolvedValue([]);
    await listConferenceApprovalQueue(now);
    expect(mocks.prisma.masterGuideCandidate.findMany.mock.calls[0]![0].where.organization.isActive).toBe(true);
  });

  it("lists only candidates the Area Coordinator approved, in conference clubs that use the feature", async () => {
    mocks.prisma.masterGuideCandidate.findMany.mockResolvedValue([
      { id: "c2", startedOn: new Date("2025-01-05T00:00:00.000Z"), mentorName: null, clubApprovedAt: new Date("2026-10-01T00:00:00.000Z"), areaApprovedAt: new Date("2026-10-20T00:00:00.000Z"), person: { firstName: "Blake", lastName: "Sample" }, organization: { name: "Beta", clubKind: "ADVENTURER" }, requirementEdition: "nad-2024", requirementRecords: [] },
    ]);
    const rows = await listConferenceApprovalQueue(now);
    expect(mocks.prisma.masterGuideCandidate.findMany.mock.calls[0]![0].where).toMatchObject({
      status: "AREA_APPROVED",
      organization: { type: "CLUB", isActive: true, guestEventId: null, clubOptionalFeatures: { some: { featureKey: "master-guide-tracking" } } },
    });
    expect(rows).toEqual([expect.objectContaining({ id: "c2", name: "Blake Sample", areaApprovedOn: "2026-10-20" })]);
  });
});

describe("the investiture list and its export", () => {
  const rowsInDb = () => [
    stored("c1", ["Avery", "Sample"], "Alpha", "2026-10-05T12:00:00.000Z"),
    stored("c2", ["Blake", "Sample"], "Beta", "2025-12-01T12:00:00.000Z", { mentorName: null }),
    stored("c3", ["=cmd", "Sample"], "Alpha", "2026-03-15T12:00:00.000Z"),
  ];

  it("reads only conference-approved candidates of conference clubs that use the feature, and selects no private column", async () => {
    mocks.prisma.masterGuideCandidate.findMany.mockResolvedValue(rowsInDb());
    const rows = await listInvestitureRows();
    const query = mocks.prisma.masterGuideCandidate.findMany.mock.calls[0]![0];
    expect(query.where).toMatchObject({ status: "CONFERENCE_APPROVED", organization: { type: "CLUB", guestEventId: null, clubOptionalFeatures: { some: { featureKey: "master-guide-tracking" } } } });
    expect(JSON.stringify(query.select)).not.toMatch(/birth|health|insurance|guardian|phone|email/i);
    expect(rows.map((row) => [row.id, row.clubYear, row.approvedOn])).toEqual([["c1", "2026-27", "2026-10-05"], ["c2", "2025-26", "2025-12-01"], ["c3", "2025-26", "2026-03-15"]]);
  });

  it("filters by club year or an approval date range, ignores anything else, and sorts oldest first", () => {
    const rows: InvestitureRow[] = [
      { id: "c1", name: "Avery Sample", organizationId: "o1", clubName: "Alpha", clubKind: "PATHFINDER", clubYear: "2026-27", approvedOn: "2026-10-05", startedOn: "2025-01-05", checklist: "0 of 27", mentorName: null },
      { id: "c2", name: "Blake Sample", organizationId: "o2", clubName: "Beta", clubKind: "ADVENTURER", clubYear: "2025-26", approvedOn: "2025-12-01", startedOn: "2024-01-05", checklist: "0 of 27", mentorName: "Sam Sample" },
    ];
    expect(parseInvestitureFilters({ clubYear: "2026-27", from: "bad", to: "2026-02-31" })).toEqual({ clubYear: "2026-27", from: null, to: null });
    expect(parseInvestitureFilters({ clubYear: "<script>" })).toEqual({ clubYear: null, from: null, to: null });
    expect(filterInvestiture(rows, { clubYear: "2026-27", from: null, to: null }).map((row) => row.id)).toEqual(["c1"]);
    expect(filterInvestiture(rows, { clubYear: null, from: "2025-12-01", to: "2025-12-31" }).map((row) => row.id)).toEqual(["c2"]);
    expect(sortInvestiture(rows).map((row) => row.id)).toEqual(["c2", "c1"]);
    expect(sortInvestiture(rows, parseInvestitureSort({ sort: "name", dir: "asc" })).map((row) => row.id)).toEqual(["c1", "c2"]);
    expect(sortInvestiture(rows, parseInvestitureSort({ sort: "club;drop", dir: "desc" })).map((row) => row.id)).toEqual(["c2", "c1"]);
    expect(investitureClubYears(rows)).toEqual(["2026-27", "2025-26"]);
  });

  it("sends the CSV to a Clubs Administrator with only the page's columns, audited before the file is sent, with the row count and filters and no row", async () => {
    as(people.clubsAdmin!);
    mocks.prisma.masterGuideCandidate.findMany.mockResolvedValue(rowsInDb());
    const response = await get("?clubYear=2025-26&from=2026-01-01&to=2026-06-30&junk=1");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toMatch(/2025-26-master-guide-investiture-\d{4}-\d{2}-\d{2}\.csv/);
    const body = await response.text();
    for (const heading of INVESTITURE_CSV_HEADER) expect(body).toContain(`"${heading}"`);
    expect(body).not.toMatch(/birth|health|insurance|guardian/i);
    // The one matching row is the formula-looking name, guarded by toCsv.
    expect(body).toContain("\"'=cmd Sample\"");
    expect(body).not.toContain("Avery");
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);
    const entry = mocks.writeAuditLog.mock.calls[0]![0];
    expect(entry).toMatchObject({
      actorUserId: "clubs-1",
      action: "MASTER_GUIDE_INVESTITURE_EXPORTED",
      metadata: { actorRole: "CLUBS_ADMINISTRATOR", rowCount: 1, filtered: true, filters: { clubYear: "2025-26", from: "2026-01-01", to: "2026-06-30" } },
    });
    expect(JSON.stringify(entry)).not.toMatch(/Sample|cmd|junk/);
  });

  it("builds the header and one line per candidate with the ministry and an empty mentor", () => {
    const [header, line] = investitureCsvRows([{ id: "c1", name: "Avery Sample", organizationId: "o1", clubName: "Alpha", clubKind: "ADVENTURER", clubYear: "2026-27", approvedOn: "2026-10-05", startedOn: "2025-01-05", checklist: "0 of 27", mentorName: null }]);
    expect(header).toEqual([...INVESTITURE_CSV_HEADER]);
    expect(line).toEqual(["Avery Sample", "Alpha", "Adventurer club", "2026-27", "2026-10-05", "2025-01-05", ""]);
  });
});
