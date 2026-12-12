import { beforeEach, describe, expect, it, vi } from "vitest";

/** The badge routes (#2047, slice 3): system administrator only, module on, every request; the PDF is audited before it is sent. */
const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  isModuleEnabled: vi.fn(),
  buildBadgeSheet: vi.fn(),
  auditBadgeExport: vi.fn(),
  resolveBadgeScan: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: mocks.isModuleEnabled }));
vi.mock("@/modules/constituency-session/badge-repository", () => ({
  buildBadgeSheet: mocks.buildBadgeSheet,
  auditBadgeExport: mocks.auditBadgeExport,
  resolveBadgeScan: mocks.resolveBadgeScan,
}));

import { GET as getPdf } from "@/app/api/events/[eventId]/constituency/badges/pdf/route";
import { POST as postScan } from "@/app/api/events/[eventId]/constituency/check-in/scan/route";

const sysadmin = { id: "admin-1", email: "admin@example.test", displayName: "Admin", globalRole: "SYSTEM_ADMIN" };
const eventAdmin = { id: "staff-1", email: "staff@example.test", displayName: "Staff", globalRole: null };
const base = "https://events.imsda.test/api/events/event-1/constituency";
const context = { params: Promise.resolve({ eventId: "event-1" }) };
const scan = (body: unknown) => new Request(`${base}/check-in/scan`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const everyRoute = () => [() => getPdf(new Request(`${base}/badges/pdf`), context), () => postScan(scan({ code: "x" }), context)];
const repositoryCalls = () => [mocks.buildBadgeSheet, mocks.auditBadgeExport, mocks.resolveBadgeScan];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentSession.mockResolvedValue({ user: sysadmin });
  mocks.isModuleEnabled.mockResolvedValue(true);
  mocks.buildBadgeSheet.mockResolvedValue({ pdf: new TextEncoder().encode("%PDF-1.7 synthetic"), badgeCount: 3 });
  mocks.resolveBadgeScan.mockResolvedValue({ delegateId: "d-1" });
});

describe("who may print or scan badges (#2047, slice 3)", () => {
  it("refuses everyone who is not a system administrator and touches nothing", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: eventAdmin });
    for (const call of everyRoute()) expect((await call()).status).toBe(403);
    for (const call of repositoryCalls()) expect(call).not.toHaveBeenCalled();
  });

  it("refuses a signed-out request", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    for (const call of everyRoute()) expect((await call()).status).toBe(401);
    for (const call of repositoryCalls()) expect(call).not.toHaveBeenCalled();
  });

  it("answers 404 while the module is off", async () => {
    mocks.isModuleEnabled.mockResolvedValue(false);
    for (const call of everyRoute()) expect((await call()).status).toBe(404);
    for (const call of repositoryCalls()) expect(call).not.toHaveBeenCalled();
  });
});

describe("the badge PDF route", () => {
  it("sends a private PDF named without any person, and audits the count and filters first", async () => {
    const order: string[] = [];
    mocks.buildBadgeSheet.mockImplementation(async () => { order.push("build"); return { pdf: new TextEncoder().encode("%PDF-1.7 synthetic"), badgeCount: 3 }; });
    mocks.auditBadgeExport.mockImplementation(async () => { order.push("audit"); });
    const response = await getPdf(new Request(`${base}/badges/pdf?type=AT_LARGE&church=Maple%20Grove`), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Content-Disposition")).toMatch(/^attachment; filename="event-1-constituency-badges-at-large-\d{4}-\d{2}-\d{2}\.pdf"$/);
    expect(await response.text()).toContain("%PDF-");
    expect(mocks.buildBadgeSheet).toHaveBeenCalledWith("event-1", { type: "AT_LARGE", church: "Maple Grove" });
    expect(mocks.auditBadgeExport).toHaveBeenCalledWith("event-1", "admin-1", 3, { type: "AT_LARGE", church: "Maple Grove" });
    expect(order).toEqual(["build", "audit"]);
  });

  it("answers 413 with the filter-by-type-or-church message when the choice is over the cap", async () => {
    const { ConstituencyError } = await import("@/modules/constituency-session/access");
    const { BADGES_OVER_CAP_MESSAGE } = await import("@/modules/constituency-session/badges-domain");
    mocks.buildBadgeSheet.mockRejectedValue(new ConstituencyError(BADGES_OVER_CAP_MESSAGE, "REQUEST_TOO_LARGE", 413));
    const response = await getPdf(new Request(`${base}/badges/pdf`), context);
    expect(response.status).toBe(413);
    expect((await response.json()).message).toMatch(/Filter by delegate type or by church/);
    expect(mocks.auditBadgeExport).not.toHaveBeenCalled();
  });

  it("is not audited when no sheet could be made", async () => {
    const { ConstituencyError } = await import("@/modules/constituency-session/access");
    mocks.buildBadgeSheet.mockRejectedValue(new ConstituencyError("No delegates match those filters, so there are no badges to print.", "DELEGATE_NOT_FOUND", 404));
    const response = await getPdf(new Request(`${base}/badges/pdf?type=OBSERVER`), context);
    expect(response.status).toBe(404);
    expect(mocks.auditBadgeExport).not.toHaveBeenCalled();
  });
});

describe("the badge scan route", () => {
  it("hands the scanned text to the lookup and answers with the delegate id only", async () => {
    const response = await postScan(scan({ code: "imsda-delegate.v1.abc.def" }), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ delegateId: "d-1" });
    expect(mocks.resolveBadgeScan).toHaveBeenCalledWith("event-1", "imsda-delegate.v1.abc.def");
  });

  it("rejects extra fields and an oversize code, and never echoes what was scanned", async () => {
    expect((await postScan(scan({ code: "x", extra: 1 }), context)).status).toBe(400);
    const long = await postScan(scan({ code: "Distinctive-Synthetic-Scan".repeat(200) }), context);
    expect(long.status).toBe(400);
    expect(JSON.stringify(await long.json())).not.toContain("Distinctive-Synthetic-Scan");
    expect(mocks.resolveBadgeScan).not.toHaveBeenCalled();
  });
});
