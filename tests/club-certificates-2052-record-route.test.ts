import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Record and print for a club's own certificates (#2052): the POST route records only when asked, with the same gate as the
 * certificates page, and returns to the print page with the layout and logo kept. The access check and the database are
 * mocked. Synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  requireRosterAccess: vi.fn(),
  recordCertificateSheets: vi.fn(),
  rejectCrossOriginRequest: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/club-certificates/actor", () => ({ certificateActor: () => ({ accountId: "account-1" }) }));
vi.mock("@/modules/club-rosters/access", async () => {
  const actual = await vi.importActual<typeof import("@/modules/club-rosters/access")>("@/modules/club-rosters/access");
  return { ...actual, requireRosterAccess: mocks.requireRosterAccess };
});
vi.mock("@/modules/club-certificates/repository", async () => {
  const actual = await vi.importActual<typeof import("@/modules/club-certificates/repository")>("@/modules/club-certificates/repository");
  return { ...actual, recordCertificateSheets: mocks.recordCertificateSheets };
});

import { POST } from "@/app/api/attendee/clubs/[organizationId]/certificates/record/route";
import { RosterAccessError } from "@/modules/club-rosters/access";
import { CertificateRecordError } from "@/modules/club-certificates/repository";

const params = { params: Promise.resolve({ organizationId: "club-1" }) };
const form = (fields: [string, string][]) => new Request("https://events.imsda.test/api/attendee/clubs/club-1/certificates/record", { method: "POST", headers: { origin: "https://events.imsda.test" }, body: new URLSearchParams(fields) });
const fields: [string, string][] = [["items", "h:m1:h1"], ["items", "c:m2:RANGER"], ["layout", "4"], ["logo", "tlt"]];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.requireRosterAccess.mockResolvedValue({ capabilities: { editProfile: true }, actor: { kind: "attendee" } });
  mocks.recordCertificateSheets.mockResolvedValue({ clubName: "Test Pathfinders", clubKind: null, sheets: [] });
});

describe("Record and print for a club (POST)", () => {
  it("records the picked items for the signed-in club and returns to the print page with the layout and logo, asking for one print", async () => {
    const response = await POST(form(fields), params);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/account/clubs/club-1/certificates/print?items=h%3Am1%3Ah1&items=c%3Am2%3ARANGER&layout=4&logo=tlt&printed=1");
    expect(mocks.requireRosterAccess).toHaveBeenCalledWith("club-1", expect.any(Date), "editProfile");
    expect(mocks.recordCertificateSheets).toHaveBeenCalledTimes(1);
    const call = mocks.recordCertificateSheets.mock.calls[0]!;
    expect(call[0]).toBe("club-1");
    expect(call[1]).toEqual({ editProfile: true });
    expect(call[2]).toEqual(["h:m1:h1", "c:m2:RANGER"]);
    expect(call[3]).toEqual({ accountId: "account-1" });
  });

  it("leaves out the default layout and an unpicked logo from the address", async () => {
    const response = await POST(form([["items", "h:m1:h1"], ["layout", "9"]]), params);
    expect(response.headers.get("location")).toBe("/account/clubs/club-1/certificates/print?items=h%3Am1%3Ah1&printed=1");
  });

  const printPage = "/account/clubs/club-1/certificates/print?items=h%3Am1%3Ah1&items=c%3Am2%3ARANGER&layout=4&logo=tlt";

  it.each([
    ["ROLE_NOT_ALLOWED", 403],
    ["SIGN_IN_REQUIRED", 401],
    ["NOT_FOUND", 404],
  ] as const)("sends a %s refusal back to the print page (a page, not JSON), recording nothing", async (code, status) => {
    mocks.requireRosterAccess.mockRejectedValue(new RosterAccessError(code, status, "Refused."));
    const response = await POST(form(fields), params);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(printPage);
    expect(mocks.recordCertificateSheets).not.toHaveBeenCalled();
  });

  it("sends the person back to the print page, not to JSON, when the club has the module off or the viewer may not use it", async () => {
    mocks.recordCertificateSheets.mockResolvedValue(null);
    const response = await POST(form(fields), params);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(printPage);
  });

  it("refuses a cross-origin request before anything else", async () => {
    mocks.rejectCrossOriginRequest.mockReturnValue(Response.json({ error: "INVALID_REQUEST_ORIGIN" }, { status: 403 }));
    expect((await POST(form(fields), params)).status).toBe(403);
    expect(mocks.requireRosterAccess).not.toHaveBeenCalled();
    expect(mocks.recordCertificateSheets).not.toHaveBeenCalled();
  });

  it("returns to the print page with a problem marker, not a print request, when no number could be made", async () => {
    mocks.recordCertificateSheets.mockRejectedValue(new CertificateRecordError());
    const response = await POST(form(fields), params);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("problem=1");
    expect(response.headers.get("location")).not.toContain("printed=1");
  });
});
