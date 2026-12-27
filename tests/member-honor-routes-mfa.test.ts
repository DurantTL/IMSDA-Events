import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The honors routes behind the real roster gate (#486, ADR 0005 Addendum A
 * §5): neither `modules/honors/member-honor-access` nor
 * `modules/club-rosters/access` is mocked. Only the lookups underneath them
 * (the attendee session, club grants, MFA enrollment, passkeys, the Area
 * Coordinator grant, and the staff act-as) are stubbed.
 */
const mocks = vi.hoisted(() => ({
  getCurrentAttendee: vi.fn(),
  listDirectedClubs: vi.fn(),
  findEnrollment: vi.fn(),
  findSession: vi.fn(),
  countPasskeys: vi.fn(),
  findSettings: vi.fn(),
  findAreaGrant: vi.fn(),
  findOrganization: vi.fn(),
  listClubHonorsPage: vi.fn(),
  listActiveHonorOptions: vi.fn(),
  recordMemberHonorEntries: vi.fn(),
  voidMemberHonorEntry: vi.fn(),
  removeMemberHonorEntry: vi.fn(),
  listMemberHonorHistory: vi.fn(),
  auditClubHonorsExport: vi.fn(),
  saveHonorsGridImport: vi.fn(),
  addToHonorArchive: vi.fn(),
  acting: vi.fn(() => null as unknown),
  deleteFromHonorArchive: vi.fn(),
  undoHonorsGridImport: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: async () => "OK" }));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    attendeeMfaEnrollment: { findUnique: mocks.findEnrollment },
    attendeeSession: { findUnique: mocks.findSession },
    attendeePasskey: { count: mocks.countPasskeys },
    platformSettings: { findUnique: mocks.findSettings },
    areaCoordinatorGrant: { findUnique: mocks.findAreaGrant },
    organization: {
      findUnique: mocks.findOrganization,
      // The coordinator scope lookup (#843): an active club only; the double stands in for the database's ministry filter.
      findFirst: async (args: unknown) => {
        const organization = await mocks.findOrganization(args) as { type: string; isActive: boolean } | null;
        return organization && organization.type === "CLUB" && organization.isActive ? organization : null;
      },
    },
  }),
}));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: async () => mocks.acting() }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/honors/archive-repository", () => ({ addToHonorArchive: mocks.addToHonorArchive, deleteFromHonorArchive: mocks.deleteFromHonorArchive }));
vi.mock("@/modules/honors/grid-import-repository", () => ({ saveHonorsGridImport: mocks.saveHonorsGridImport, undoHonorsGridImport: mocks.undoHonorsGridImport }));
vi.mock("@/modules/honors/member-honor-repository", async () => {
  const actual = await vi.importActual<typeof import("@/modules/honors/member-honor-repository")>("@/modules/honors/member-honor-repository");
  return {
    ...actual,
    listClubHonorsPage: mocks.listClubHonorsPage,
    listActiveHonorOptions: mocks.listActiveHonorOptions,
    recordMemberHonorEntries: mocks.recordMemberHonorEntries,
    voidMemberHonorEntry: mocks.voidMemberHonorEntry,
    removeMemberHonorEntry: mocks.removeMemberHonorEntry,
    listMemberHonorHistory: mocks.listMemberHonorHistory,
    auditClubHonorsExport: mocks.auditClubHonorsExport,
  };
});

import { GET as CLUB_HONORS_GET, POST as CLUB_HONORS_POST } from "@/app/api/attendee/clubs/[organizationId]/honors/route";
import { GET as CSV_GET } from "@/app/api/attendee/clubs/[organizationId]/honors/csv/route";
import { GET as MEMBER_GET, POST as MEMBER_POST } from "@/app/api/attendee/clubs/[organizationId]/roster/[memberId]/honors/route";
import { POST as PREVIEW_POST } from "@/app/api/attendee/clubs/[organizationId]/honors/import-preview/route";
import { DELETE as IMPORT_DELETE, POST as IMPORT_POST } from "@/app/api/attendee/clubs/[organizationId]/honors/import/route";
import { DELETE as ARCHIVE_DELETE, POST as ARCHIVE_POST } from "@/app/api/attendee/clubs/[organizationId]/honors/archive/route";
import { DELETE as REMOVE_DELETE } from "@/app/api/attendee/clubs/[organizationId]/roster/[memberId]/honors/[entryId]/route";
import { POST as VOID_POST } from "@/app/api/attendee/clubs/[organizationId]/roster/[memberId]/honors/[entryId]/void/route";

const upload = (content = "Name,Knot Tying\nTest Member,X\n") => {
  const body = new FormData();
  body.set("file", new File([content], "grid.csv", { type: "text/csv" }));
  return new Request("https://events.imsda.test/api/attendee/x", { method: "POST", headers: { origin: "https://events.imsda.test" }, body });
};
const club = { organizationId: "club-1", name: "Test Pathfinders", role: "DIRECTOR", sponsoringChurch: null };
const account = { id: "director-1", verifiedEmail: "director@example.test", displayName: "Test Director" };
const ctx = () => ({ params: Promise.resolve({ organizationId: "club-1" }) });
const memberCtx = () => ({ params: Promise.resolve({ organizationId: "club-1", memberId: "member-1" }) });
const getRequest = () => new Request("https://events.imsda.test/api/attendee/x");
const postRequest = (body: unknown) => new Request("https://events.imsda.test/api/attendee/x", {
  method: "POST",
  headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
  body: JSON.stringify(body),
});
const voidCtx = () => ({ params: Promise.resolve({ organizationId: "club-1", memberId: "member-1", entryId: "entry-1" }) });
const entry = { honorId: "honor-1", status: "IN_PROGRESS", completionDate: "", note: "" };

/** Every honors route, called the way the browser would. */
const calls = [
  ["GET club honors", () => CLUB_HONORS_GET(getRequest(), ctx())],
  ["POST bulk entry", () => CLUB_HONORS_POST(postRequest({ ...entry, memberIds: ["member-1"] }), ctx())],
  ["GET CSV export", () => CSV_GET(getRequest(), ctx())],
  ["POST spreadsheet preview", () => PREVIEW_POST(upload(), ctx())],
  ["GET member history", () => MEMBER_GET(getRequest(), memberCtx())],
  ["POST member entry", () => MEMBER_POST(postRequest(entry), memberCtx())],
  ["POST void entry", () => VOID_POST(postRequest({ reason: "Wrong person" }), voidCtx())],
  ["DELETE remove entry", () => REMOVE_DELETE(new Request("https://events.imsda.test/api/attendee/x", { method: "DELETE", headers: { origin: "https://events.imsda.test" } }), voidCtx())],
] as const;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getCurrentAttendee.mockResolvedValue({ account, via: "attendee", sessionId: "session-1" });
  mocks.listDirectedClubs.mockResolvedValue([club]);
  mocks.findEnrollment.mockResolvedValue({ status: "ACTIVE" });
  mocks.findSession.mockResolvedValue({ secondFactorVerifiedAt: new Date(Date.now() - 60_000) });
  mocks.countPasskeys.mockResolvedValue(0);
  mocks.findSettings.mockResolvedValue({ passkeyRpId: null });
  mocks.findAreaGrant.mockResolvedValue(null);
  mocks.findOrganization.mockResolvedValue({ type: "CLUB", isActive: true });
  mocks.listClubHonorsPage.mockResolvedValue([]);
  mocks.listActiveHonorOptions.mockResolvedValue([]);
  mocks.recordMemberHonorEntries.mockResolvedValue(undefined);
  mocks.voidMemberHonorEntry.mockResolvedValue(undefined);
  mocks.removeMemberHonorEntry.mockResolvedValue({ withdrawnRequests: 0 });
  mocks.listMemberHonorHistory.mockResolvedValue({ firstName: "Test", lastName: "Member", current: [], history: [] });
  mocks.auditClubHonorsExport.mockResolvedValue(undefined);
});

function expectNothingRead() {
  expect(mocks.listClubHonorsPage).not.toHaveBeenCalled();
  expect(mocks.listMemberHonorHistory).not.toHaveBeenCalled();
  expect(mocks.recordMemberHonorEntries).not.toHaveBeenCalled();
  expect(mocks.voidMemberHonorEntry).not.toHaveBeenCalled();
  expect(mocks.removeMemberHonorEntry).not.toHaveBeenCalled();
  expect(mocks.auditClubHonorsExport).not.toHaveBeenCalled();
}

describe("honors routes refuse exactly like the roster", () => {
  it.each(calls)("%s: MFA_SETUP_REQUIRED when no authenticator or passkey is set up", async (_name, call) => {
    mocks.findEnrollment.mockResolvedValue(null);
    const response = await call();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "MFA_SETUP_REQUIRED" });
    expectNothingRead();
  });

  it.each(calls)("%s: MFA_UNLOCK_REQUIRED when the roster hasn't been unlocked this session", async (_name, call) => {
    mocks.findSession.mockResolvedValue({ secondFactorVerifiedAt: null });
    const response = await call();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "MFA_UNLOCK_REQUIRED" });
    expectNothingRead();
  });

  it("an Area Coordinator who also directs this club still has to unlock; the read-only fallback never skips it", async () => {
    mocks.findSession.mockResolvedValue({ secondFactorVerifiedAt: null });
    mocks.findAreaGrant.mockResolvedValue({ revokedAt: null, expiresAt: null });
    const response = await CLUB_HONORS_GET(getRequest(), ctx());
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "MFA_UNLOCK_REQUIRED" });
  });

  it("opens for an unlocked director and audits the CSV export", async () => {
    const response = await CSV_GET(getRequest(), ctx());
    expect(response.status).toBe(200);
    expect(mocks.auditClubHonorsExport).toHaveBeenCalledWith("club-1", expect.any(String), 0, { accountId: "director-1" }, false);
  });

  it("gives an Area Coordinator with no club role read-only access, and 404 for a non-club organization", async () => {
    mocks.listDirectedClubs.mockResolvedValue([]);
    mocks.findAreaGrant.mockResolvedValue({ revokedAt: null, expiresAt: null });
    const read = await CLUB_HONORS_GET(getRequest(), ctx());
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ readOnly: true });
    const write = await CLUB_HONORS_POST(postRequest({ ...entry, memberIds: ["member-1"] }), ctx());
    expect(write.status).toBe(404);
    expect(mocks.recordMemberHonorEntries).not.toHaveBeenCalled();

    mocks.findOrganization.mockResolvedValue({ type: "CHURCH", isActive: true });
    const church = await CLUB_HONORS_GET(getRequest(), ctx());
    expect(church.status).toBe(404);
  });
});

describe("remove route permissions (#2163)", () => {
  const removeCall = () => REMOVE_DELETE(new Request("https://events.imsda.test/api/attendee/x", { method: "DELETE", headers: { origin: "https://events.imsda.test" } }), voidCtx());

  it.each(["DIRECTOR", "DEPUTY"])("lets a %s of the club remove an entry", async (role) => {
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, role }]);
    const response = await removeCall();
    expect(response.status).toBe(200);
    expect(mocks.removeMemberHonorEntry).toHaveBeenCalledWith("club-1", "member-1", "entry-1", { accountId: "director-1" });
  });

  it.each(["REGISTRAR", "REPORTER"])("refuses a %s, who may not remove", async (role) => {
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, role }]);
    expect((await removeCall()).status).toBe(403);
    expect(mocks.removeMemberHonorEntry).not.toHaveBeenCalled();
  });

  it("refuses a different club's director and an Area Coordinator", async () => {
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, organizationId: "club-2" }]);
    expect((await removeCall()).status).toBe(404);
    mocks.listDirectedClubs.mockResolvedValue([]);
    mocks.findAreaGrant.mockResolvedValue({ revokedAt: null, expiresAt: null });
    expect((await removeCall()).status).toBe(404);
    expect(mocks.removeMemberHonorEntry).not.toHaveBeenCalled();
  });

  it("answers 409 telling the user to use Void when a certificate exists, and 403 for another club's entry", async () => {
    const { MemberHonorError } = await import("@/modules/honors/member-honor-repository");
    mocks.removeMemberHonorEntry.mockRejectedValueOnce(new MemberHonorError("ENTRY_NOT_REMOVABLE", "A certificate exists. Use Void instead."));
    const refused = await removeCall();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "ENTRY_NOT_REMOVABLE", message: expect.stringContaining("Use Void") });
    mocks.removeMemberHonorEntry.mockRejectedValueOnce(new MemberHonorError("VOID_NOT_ALLOWED", "Only the club that recorded this entry can remove it."));
    expect((await removeCall()).status).toBe(403);
  });
});

describe("void route permissions (#591)", () => {
  const voidCall = () => VOID_POST(postRequest({ reason: "Wrong person" }), voidCtx());

  it.each(["DIRECTOR", "DEPUTY"])("lets a %s of the club void an entry", async (role) => {
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, role }]);
    const response = await voidCall();
    expect(response.status).toBe(200);
    expect(mocks.voidMemberHonorEntry).toHaveBeenCalledWith("club-1", "member-1", "entry-1", "Wrong person", { accountId: "director-1" });
  });

  it.each(["REGISTRAR", "REPORTER"])("refuses a %s, who may not void", async (role) => {
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, role }]);
    const response = await voidCall();
    expect(response.status).toBe(403);
    expect(mocks.voidMemberHonorEntry).not.toHaveBeenCalled();
  });

  it("refuses a different club's director (they have no role at this club)", async () => {
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, organizationId: "club-2" }]);
    const response = await voidCall();
    expect(response.status).toBe(404);
    expect(mocks.voidMemberHonorEntry).not.toHaveBeenCalled();
  });

  it("refuses an Area Coordinator, whose view stays read-only", async () => {
    mocks.listDirectedClubs.mockResolvedValue([]);
    mocks.findAreaGrant.mockResolvedValue({ revokedAt: null, expiresAt: null });
    const response = await voidCall();
    expect(response.status).toBe(404);
    expect(mocks.voidMemberHonorEntry).not.toHaveBeenCalled();
  });

  it("requires a reason of at least 3 characters before touching the repository", async () => {
    const response = await VOID_POST(postRequest({ reason: " a " }), voidCtx());
    expect(response.status).toBe(400);
    expect(mocks.voidMemberHonorEntry).not.toHaveBeenCalled();
  });

  it("answers 409 for a double void and 403 for another club's entry", async () => {
    const { MemberHonorError } = await import("@/modules/honors/member-honor-repository");
    mocks.voidMemberHonorEntry.mockRejectedValueOnce(new MemberHonorError("ENTRY_ALREADY_VOIDED", "This entry has already been voided."));
    const twice = await voidCall();
    expect(twice.status).toBe(409);
    expect(await twice.json()).toMatchObject({ error: "ENTRY_ALREADY_VOIDED" });
    mocks.voidMemberHonorEntry.mockRejectedValueOnce(new MemberHonorError("VOID_NOT_ALLOWED", "Only the club that recorded this entry can void it."));
    expect((await voidCall()).status).toBe(403);
  });
});

describe("honors spreadsheet preview route", () => {
  beforeEach(() => {
    mocks.listClubHonorsPage.mockResolvedValue([{ memberId: "member-1", firstName: "Test", lastName: "Member", classLevel: "FRIEND", honors: [] }]);
    mocks.listActiveHonorOptions.mockResolvedValue([{ id: "honor-1", code: "K", name: "Knot Tying" }]);
  });
  const expectNoWrites = () => {
    expect(mocks.recordMemberHonorEntries).not.toHaveBeenCalled();
    expect(mocks.voidMemberHonorEntry).not.toHaveBeenCalled();
    expect(mocks.removeMemberHonorEntry).not.toHaveBeenCalled();
  };

  it("previews for a registrar of the club, uncached and writing nothing", async () => {
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, role: "REGISTRAR" }]);
    const response = await PREVIEW_POST(upload(), ctx());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ preview: { people: [{ memberId: "member-1" }], honors: [{ honorId: "honor-1" }] } });
    expectNoWrites();
  });

  it("refuses a reporter, another club's director, an Area Coordinator and a signed-out visitor", async () => {
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, role: "REPORTER" }]);
    expect((await PREVIEW_POST(upload(), ctx())).status).toBe(403);
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, organizationId: "club-2" }]);
    expect((await PREVIEW_POST(upload(), ctx())).status).toBe(404);
    mocks.listDirectedClubs.mockResolvedValue([]);
    mocks.findAreaGrant.mockResolvedValue({ revokedAt: null, expiresAt: null });
    expect((await PREVIEW_POST(upload(), ctx())).status).toBe(404);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect((await PREVIEW_POST(upload(), ctx())).status).toBe(401);
    expect(mocks.listClubHonorsPage).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it("refuses a file over the size limit and a file with no grid", async () => {
    expect((await PREVIEW_POST(upload("x".repeat(5_200_000)), ctx())).status).toBe(413);
    const noGrid = await PREVIEW_POST(upload("Name,Phone\nTest Member,none\n"), ctx());
    expect(noGrid.status).toBe(400);
    expect(await noGrid.json()).toMatchObject({ error: "INVALID_HONORS_GRID" });
    expectNoWrites();
  });
});

describe("honors spreadsheet save and undo route", () => {
  const send = (method: "POST" | "DELETE", body: unknown) => new Request("https://events.imsda.test/api/attendee/x", { method, headers: { origin: "https://events.imsda.test", "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const records = [{ memberId: "member-1", honorId: "honor-1", meaning: "HAS" }];
  const batchId = "11111111-1111-4111-8111-111111111111";

  beforeEach(() => {
    mocks.saveHonorsGridImport.mockReset().mockResolvedValue({ batchId, added: 1, skipped: 0, markedInHand: 0 });
    mocks.undoHonorsGridImport.mockReset().mockResolvedValue({ voided: 1 });
  });

  it("saves for a registrar, and lets only a director or deputy undo", async () => {
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, role: "REGISTRAR" }]);
    expect((await IMPORT_POST(send("POST", { records }), ctx())).status).toBe(200);
    expect(mocks.saveHonorsGridImport).toHaveBeenCalledWith("club-1", records, expect.anything());
    expect((await IMPORT_DELETE(send("DELETE", { batchId }), ctx())).status).toBe(403);
    expect(mocks.undoHonorsGridImport).not.toHaveBeenCalled();
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, role: "DEPUTY" }]);
    expect((await IMPORT_DELETE(send("DELETE", { batchId }), ctx())).status).toBe(200);
    expect(mocks.undoHonorsGridImport).toHaveBeenCalledWith("club-1", batchId, expect.anything());
  });

  it("refuses a reporter, another club, an Area Coordinator and a signed-out visitor", async () => {
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, role: "REPORTER" }]);
    expect((await IMPORT_POST(send("POST", { records }), ctx())).status).toBe(403);
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, organizationId: "club-2" }]);
    expect((await IMPORT_POST(send("POST", { records }), ctx())).status).toBe(404);
    mocks.listDirectedClubs.mockResolvedValue([]);
    mocks.findAreaGrant.mockResolvedValue({ revokedAt: null, expiresAt: null });
    expect((await IMPORT_POST(send("POST", { records }), ctx())).status).toBe(404);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect((await IMPORT_POST(send("POST", { records }), ctx())).status).toBe(401);
    expect(mocks.saveHonorsGridImport).not.toHaveBeenCalled();
  });

  it("refuses an empty or malformed save", async () => {
    for (const body of [{ records: [] }, { records: [{ ...records[0], meaning: "HAD" }] }, { records, organizationId: "club-2" }, "nonsense"]) {
      expect((await IMPORT_POST(send("POST", body), ctx())).status).toBe(400);
    }
    expect(mocks.saveHonorsGridImport).not.toHaveBeenCalled();
  });
});

describe("past-member archive route", () => {
  const send = (method: "POST" | "DELETE", body: unknown) => new Request("https://events.imsda.test/api/attendee/x", { method, headers: { origin: "https://events.imsda.test", "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const entries = [{ name: "Morgan Former", honorIds: ["honor-1"] }];
  const calls = async () => [
    (await ARCHIVE_POST(send("POST", { entries }), ctx())).status,
    (await ARCHIVE_DELETE(send("DELETE", { all: true }), ctx())).status,
  ];

  beforeEach(() => {
    mocks.addToHonorArchive.mockReset().mockResolvedValue({ added: 1, skippedOnRoster: 0 });
    mocks.deleteFromHonorArchive.mockReset().mockResolvedValue({ deleted: 1 });
  });

  it("lets the club's director and deputy add and delete", async () => {
    for (const role of ["DIRECTOR", "DEPUTY"]) {
      mocks.listDirectedClubs.mockResolvedValue([{ ...club, role }]);
      expect(await calls()).toEqual([200, 200]);
    }
    expect((await ARCHIVE_DELETE(send("DELETE", { nameKey: "former morgan" }), ctx())).status).toBe(200);
    expect(mocks.deleteFromHonorArchive).toHaveBeenLastCalledWith("club-1", "former morgan", expect.anything());
  });

  it("refuses a registrar, a reporter, another club, an Area Coordinator and a signed-out visitor", async () => {
    for (const role of ["REGISTRAR", "REPORTER"]) {
      mocks.listDirectedClubs.mockResolvedValue([{ ...club, role }]);
      expect(await calls()).toEqual([403, 403]);
    }
    mocks.listDirectedClubs.mockResolvedValue([{ ...club, organizationId: "club-2" }]);
    expect(await calls()).toEqual([404, 404]);
    mocks.listDirectedClubs.mockResolvedValue([]);
    mocks.findAreaGrant.mockResolvedValue({ revokedAt: null, expiresAt: null });
    expect(await calls()).toEqual([404, 404]);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect(await calls()).toEqual([401, 401]);
    expect(mocks.addToHonorArchive).not.toHaveBeenCalled();
    expect(mocks.deleteFromHonorArchive).not.toHaveBeenCalled();
  });
});

describe("past-member archive and staff acting as a director", () => {
  it("refuses them, so conference staff never see or change the names", async () => {
    mocks.addToHonorArchive.mockReset();
    mocks.deleteFromHonorArchive.mockReset();
    mocks.acting.mockReturnValue({ userId: "staff-1", actAsId: "act-1", role: "CLUB_DIRECTOR", organizationId: "club-1" });
    const send = (method: "POST" | "DELETE", body: unknown) => new Request("https://events.imsda.test/api/attendee/x", { method, headers: { origin: "https://events.imsda.test", "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await ARCHIVE_POST(send("POST", { entries: [{ name: "Morgan Former", honorIds: ["honor-1"] }] }), ctx())).status).toBe(403);
    expect((await ARCHIVE_DELETE(send("DELETE", { all: true }), ctx())).status).toBe(403);
    expect(mocks.addToHonorArchive).not.toHaveBeenCalled();
    expect(mocks.deleteFromHonorArchive).not.toHaveBeenCalled();
    mocks.acting.mockReturnValue(null);
  });
});
