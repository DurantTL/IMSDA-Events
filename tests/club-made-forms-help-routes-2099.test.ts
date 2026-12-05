import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The help access routes (#2099): origin check, the club's director or deputy only for giving, removing and the club's
 * CSV, a signed-in helper of the right kind for the helper CSVs, rate limits and no-store files. Synthetic data only.
 */
const mocks = vi.hoisted(() => ({
  rejectCrossOriginRequest: vi.fn(),
  requireClubLeaderViewer: vi.fn(),
  requireMadeFormHelper: vi.fn(),
  grantMadeFormHelp: vi.fn(),
  removeMadeFormHelp: vi.fn(),
  buildMadeFormCsvForClub: vi.fn(),
  buildMadeFormCsvForHelper: vi.fn(),
  checkClubMadeFormHelpRateLimit: vi.fn(),
  checkClubMadeFormCsvRateLimit: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/club-forms/access", () => ({ requireClubLeaderViewer: mocks.requireClubLeaderViewer, clubLeaderViewerFromAccess: vi.fn() }));
vi.mock("@/modules/club-made-forms/access", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/modules/club-made-forms/access")>()), requireMadeFormHelper: mocks.requireMadeFormHelper }));
vi.mock("@/modules/club-made-forms/help-access", () => ({
  grantMadeFormHelp: mocks.grantMadeFormHelp,
  removeMadeFormHelp: mocks.removeMadeFormHelp,
  buildMadeFormCsvForClub: mocks.buildMadeFormCsvForClub,
  buildMadeFormCsvForHelper: mocks.buildMadeFormCsvForHelper,
}));
vi.mock("@/modules/rate-limit/service", () => ({
  checkClubMadeFormHelpRateLimit: mocks.checkClubMadeFormHelpRateLimit,
  checkClubMadeFormCsvRateLimit: mocks.checkClubMadeFormCsvRateLimit,
}));
vi.mock("@/modules/club-rosters/access", () => ({
  RosterAccessError: class RosterAccessError extends Error {
    constructor(public readonly code: string, public readonly status: number, message: string) {
      super(message);
    }
  },
}));
vi.mock("@/modules/club-rosters/api-errors", () => ({
  RosterBodyError: class RosterBodyError extends Error { readonly code = "INVALID_JSON_BODY"; },
  readRosterJson: async (request: Request) => request.json(),
}));

import { POST as GRANT } from "@/app/api/attendee/clubs/[organizationId]/forms/made/[formId]/help/route";
import { DELETE as REMOVE } from "@/app/api/attendee/clubs/[organizationId]/forms/made/[formId]/help/[grantId]/route";
import { POST as CLUB_CSV } from "@/app/api/attendee/clubs/[organizationId]/forms/made/[formId]/csv/route";
import { POST as COORDINATOR_CSV } from "@/app/api/attendee/area-clubs/shared-forms/[formId]/csv/route";
import { POST as STAFF_CSV } from "@/app/api/staff/shared-forms/[formId]/csv/route";
import { coordinatorNavItems } from "@/components/area-clubs-subnav";
import { ClubFormError } from "@/modules/club-forms/errors";

const leader = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "ATTENDEE", accountId: "acct-1" } };
const actingStaff = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "STAFF_ACTING", userId: "staff-1", actAsId: "act-1" } };
const clubParams = { params: Promise.resolve({ organizationId: "club-a", formId: "form-1" }) };
const grantParams = { params: Promise.resolve({ organizationId: "club-a", formId: "form-1", grantId: "grant-1" }) };
const helperParams = { params: Promise.resolve({ formId: "form-1" }) };
const post = (body?: unknown) => new Request("https://events.imsda.test/x", { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.requireClubLeaderViewer.mockResolvedValue(leader);
  mocks.requireMadeFormHelper.mockResolvedValue({ kind: "STAFF", userId: "staff-1" });
  mocks.checkClubMadeFormHelpRateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.checkClubMadeFormCsvRateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.grantMadeFormHelp.mockResolvedValue({ grantId: "grant-1", expiresAt: null });
  mocks.removeMadeFormHelp.mockResolvedValue({ grantId: "grant-1" });
  mocks.buildMadeFormCsvForClub.mockResolvedValue({ csv: '"Member"\r\n', formId: "form-1" });
  mocks.buildMadeFormCsvForHelper.mockResolvedValue({ csv: '"Member"\r\n', formId: "form-1" });
});

describe("giving, removing and the club's CSV", () => {
  const calls: Array<[string, () => Promise<Response>, () => void]> = [
    ["give access", () => GRANT(post({ helperKind: "STAFF", helperId: "staff-1", days: 14 }), clubParams), () => expect(mocks.grantMadeFormHelp).not.toHaveBeenCalled()],
    ["remove access", () => REMOVE(new Request("https://events.imsda.test/x", { method: "DELETE" }), grantParams), () => expect(mocks.removeMadeFormHelp).not.toHaveBeenCalled()],
    ["download the club's CSV", () => CLUB_CSV(post(), clubParams), () => expect(mocks.buildMadeFormCsvForClub).not.toHaveBeenCalled()],
  ];
  for (const [name, run, untouched] of calls) {
    it(`refuses a cross-origin request to ${name}`, async () => {
      mocks.rejectCrossOriginRequest.mockReturnValue(Response.json({ error: "CROSS_ORIGIN" }, { status: 403 }));
      expect((await run()).status).toBe(403);
      untouched();
    });
    it(`refuses staff acting as the director to ${name}`, async () => {
      mocks.requireClubLeaderViewer.mockResolvedValue(actingStaff);
      expect((await run()).status).toBe(403);
      untouched();
    });
  }

  it("gives access for the director and passes the body on", async () => {
    const response = await GRANT(post({ helperKind: "STAFF", helperId: "staff-1", days: 7 }), clubParams);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, grantId: "grant-1" });
    expect(mocks.grantMadeFormHelp).toHaveBeenCalledWith(leader, "club-a", "form-1", { helperKind: "STAFF", helperId: "staff-1", days: 7 });
    expect(response.headers.get("Cache-Control")).toContain("no-store");
  });

  it("rate limits giving and removing access", async () => {
    mocks.checkClubMadeFormHelpRateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    expect((await GRANT(post({ helperKind: "STAFF", helperId: "staff-1" }), clubParams)).status).toBe(429);
    expect((await REMOVE(new Request("https://events.imsda.test/x", { method: "DELETE" }), grantParams)).status).toBe(429);
    expect(mocks.grantMadeFormHelp).not.toHaveBeenCalled();
    expect(mocks.removeMadeFormHelp).not.toHaveBeenCalled();
  });

  it("maps a refused person and a second helper to plain statuses", async () => {
    mocks.grantMadeFormHelp.mockRejectedValue(new ClubFormError("MADE_FORM_HELPER_NOT_ELIGIBLE", "Choose a conference staff member."));
    expect((await GRANT(post({ helperKind: "STAFF", helperId: "x" }), clubParams)).status).toBe(400);
    mocks.grantMadeFormHelp.mockRejectedValue(new ClubFormError("MADE_FORM_HELP_EXISTS", "Remove that access first."));
    expect((await GRANT(post({ helperKind: "STAFF", helperId: "x" }), clubParams)).status).toBe(409);
    mocks.removeMadeFormHelp.mockRejectedValue(new ClubFormError("MADE_FORM_HELP_NOT_FOUND", "Not found."));
    expect((await REMOVE(new Request("https://events.imsda.test/x", { method: "DELETE" }), grantParams)).status).toBe(404);
  });

  it("sends the club's CSV as a private, no-store attachment named without a person or club", async () => {
    const response = await CLUB_CSV(post(), clubParams);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/csv");
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(response.headers.get("Content-Disposition")).toMatch(/^attachment; filename="form-1-club-made-form-answers-\d{4}-\d{2}-\d{2}\.csv"$/);
  });
});

describe("the helper CSVs", () => {
  const routes: Array<[string, typeof COORDINATOR_CSV, string]> = [["an Area Coordinator", COORDINATOR_CSV, "AREA_COORDINATOR"], ["a staff member", STAFF_CSV, "STAFF"]];
  for (const [who, route, kind] of routes) {
    it(`asks for ${who} and refuses a cross-origin request or nobody signed in`, async () => {
      mocks.rejectCrossOriginRequest.mockReturnValue(Response.json({ error: "CROSS_ORIGIN" }, { status: 403 }));
      expect((await route(post(), helperParams)).status).toBe(403);
      mocks.rejectCrossOriginRequest.mockReturnValue(null);
      mocks.requireMadeFormHelper.mockRejectedValue(new ClubFormError("FORBIDDEN", "Sign in as the person the club shared this form with."));
      expect((await route(post(), helperParams)).status).toBe(403);
      expect(mocks.requireMadeFormHelper).toHaveBeenCalledWith(kind);
      expect(mocks.buildMadeFormCsvForHelper).not.toHaveBeenCalled();
    });

    it(`sends the file to ${who} and answers not found once the grant is gone`, async () => {
      const response = await route(post(), helperParams);
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toContain("no-store");
      expect(mocks.buildMadeFormCsvForHelper).toHaveBeenCalledWith({ kind: "STAFF", userId: "staff-1" }, "form-1");
      mocks.buildMadeFormCsvForHelper.mockRejectedValue(new ClubFormError("MADE_FORM_NOT_FOUND", "That form could not be found."));
      expect((await route(post(), helperParams)).status).toBe(404);
    });

    it(`rate limits ${who}`, async () => {
      mocks.checkClubMadeFormCsvRateLimit.mockResolvedValue({ allowed: false, decisions: [] });
      expect((await route(post(), helperParams)).status).toBe(429);
      expect(mocks.buildMadeFormCsvForHelper).not.toHaveBeenCalled();
    });
  }
});

describe("the coordinator menu", () => {
  it("lists Shared with you only when asked, so a coordinator without a grant sees no new item", () => {
    expect(coordinatorNavItems().some((item) => item.label === "Shared with you")).toBe(false);
    expect(coordinatorNavItems({ showSharedForms: true }).find((item) => item.label === "Shared with you")).toMatchObject({ href: "/account/area-clubs/shared-forms" });
  });
});

describe("the helpers' answers pages are server pages (#2099)", () => {
  it("import no client module helpers, which would crash a server render", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["app/(workspace)/home/shared-forms/[formId]/page.tsx", "app/(public)/account/(portal)/area-clubs/shared-forms/[formId]/page.tsx"]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toContain("@/components/club-forms-lists");
    }
  });
});
