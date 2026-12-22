import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => {
  class MockAccessDeniedError extends Error {
    status = 403;
    code = "PERMISSION_DENIED";
  }
  return {
    AccessDeniedError: MockAccessDeniedError,
    requirePermission: vi.fn(),
    loadRegistrationTimeline: vi.fn(),
    writeAuditLog: vi.fn(),
    viewer: vi.fn(),
    loadPersonCommunications: vi.fn(),
    getPersonDetail: vi.fn(),
    permissions: [] as string[],
  };
});

vi.mock("@/modules/access/authorization", () => ({
  AccessDeniedError: mocks.AccessDeniedError,
  requirePermission: mocks.requirePermission,
  effectivePermissions: () => mocks.permissions,
}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: vi.fn() }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: vi.fn() }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/reporting/export-scope", () => ({ eventFileScope: async () => "synthetic-event" }));
vi.mock("@/modules/communications/timeline-repository", () => ({
  loadRegistrationTimeline: mocks.loadRegistrationTimeline,
  findEventTimeZone: async () => "America/Chicago",
}));
vi.mock("@/modules/system-admin/people-access", () => ({ resolvePeopleViewer: mocks.viewer }));
vi.mock("@/modules/system-admin/people-directory", () => ({ getPersonDetail: mocks.getPersonDetail }));
vi.mock("@/modules/system-admin/person-communications", () => ({ loadPersonCommunications: mocks.loadPersonCommunications }));

import { GET as exportPerson } from "@/app/api/admin/people/[kind]/[id]/communications/export/route";
import { GET as exportRegistration } from "@/app/api/events/[eventId]/registrations/[registrationId]/communications/export/route";
import { withoutRegistrationParam } from "@/lib/registration-param";
import { parseTimelineFilters, registrationFilterAddress, timelineFilterWhere } from "@/modules/communications/timeline-domain";

const registrationContext = { params: Promise.resolve({ eventId: "evt_1", registrationId: "reg_1" }) };
const personContext = { params: Promise.resolve({ kind: "staff", id: "usr_1" }) };
const request = (query = "") => new Request(`https://events.imsda.test/export${query}`);

const row = {
  id: "msg_1", createdAt: "2026-12-01T18:00:00.000Z", messageType: "Event Announcement", subject: "=HYPERLINK(\"x\")",
  recipientName: "+Sam", recipientEmail: "sam@example.test", recipientRole: "Registrant", templateVersionLabel: "Version 1",
  batch: null, senderName: "IMSDA Events", replyTo: null, status: "SENT", providerDeliveryStatus: null, attemptCount: 1,
  capturedAt: null, sentAt: "2026-12-01T18:00:00.000Z", deliveredAt: null, failedAt: null, retryOfMessageId: null, documents: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requirePermission.mockResolvedValue({ user: { id: "staff-1" }, membership: {} });
  mocks.permissions = ["VIEW_REPORTS", "VIEW_SENSITIVE_DATA"];
  mocks.loadRegistrationTimeline.mockResolvedValue({ rows: [row], limit: 2000, hasMore: false, types: [] });
});

describe("timeline filters (#179)", () => {
  it("ignores unknown choices and impossible dates", () => {
    expect(parseTimelineFilters((name) => ({ type: "a b", delivery: "everything", since: "2026-02-30", until: "soon" })[name])).toEqual({ type: "", delivery: "", since: "", until: "" });
  });

  it("reads dates as whole days in the event's zone and matches delivery the way the label does", () => {
    expect(timelineFilterWhere({ type: "EVENT_ANNOUNCEMENT", delivery: "delivered", since: "2026-12-01", until: "2026-12-01" }, "America/Chicago")).toEqual([
      { templateKey: "EVENT_ANNOUNCEMENT" },
      { createdAt: { gte: new Date("2026-12-01T06:00:00.000Z") } },
      { createdAt: { lt: new Date("2026-12-02T06:00:00.000Z") } },
      { providerDeliveryStatus: "DELIVERED" },
    ]);
  });
});

describe("history filters in the web address (#179, B2)", () => {
  it("uses prefixed names and drops them with the registration on close", () => {
    expect(registrationFilterAddress({ type: "PAYMENT_RECEIPT", delivery: "", since: "", until: "" })).toEqual({ emailType: "PAYMENT_RECEIPT", emailDelivery: "", emailSince: "", emailUntil: "" });
    expect(withoutRegistrationParam("event=e&registration=r&emailType=A&emailDelivery=sent&emailSince=2026-12-01&emailUntil=2026-12-02")).toBe("event=e");
  });
});

describe("registration history export (#179)", () => {
  it("checks the event permission, keeps the filters, guards formulas and audits the download", async () => {
    const response = await exportRegistration(request("?delivery=sent"), registrationContext);
    expect(mocks.requirePermission).toHaveBeenCalledWith(undefined, "evt_1", "VIEW_REPORTS", expect.anything());
    expect(mocks.loadRegistrationTimeline).toHaveBeenCalledWith(expect.objectContaining({ eventId: "evt_1", registrationId: "reg_1", filters: { type: "", delivery: "sent", since: "", until: "" } }));
    expect(response.headers.get("Content-Disposition")).toMatch(/synthetic-event-registration-communications-\d{4}-\d{2}-\d{2}\.csv/);
    const csv = await response.text();
    expect(csv).toContain("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csv).toContain("\"'+Sam\"");
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "REGISTRATION_COMMUNICATIONS_EXPORTED", eventId: "evt_1", metadata: { messageCount: 1, filters: { type: "", delivery: "sent", since: "", until: "" } } }));
  });

  it("gives nothing to a viewer without the permission", async () => {
    mocks.requirePermission.mockRejectedValue(new mocks.AccessDeniedError("No access."));
    const response = await exportRegistration(request(), registrationContext);
    expect(response.status).toBe(403);
    expect(mocks.loadRegistrationTimeline).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("also needs the sensitive-data permission", async () => {
    mocks.permissions = ["VIEW_REPORTS"];
    expect((await exportRegistration(request(), registrationContext)).status).toBe(403);
    expect(mocks.loadRegistrationTimeline).not.toHaveBeenCalled();
  });

  it("gives nothing for a registration of another event", async () => {
    mocks.loadRegistrationTimeline.mockResolvedValue(null);
    expect((await exportRegistration(request(), registrationContext)).status).toBe(404);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

describe("cross-event person export (#179)", () => {
  it.each([[{ user: null, scope: null }, 401], [{ user: { id: "u" }, scope: "clubs" }, 403], [{ user: { id: "u" }, scope: null }, 403]])("refuses %o", async (viewer, status) => {
    mocks.viewer.mockResolvedValue(viewer);
    expect((await exportPerson(request(), personContext)).status).toBe(status);
    expect(mocks.loadPersonCommunications).not.toHaveBeenCalled();
  });

  it("asks the audited loader, marked as an export", async () => {
    mocks.viewer.mockResolvedValue({ user: { id: "u", globalRole: "SYSTEM_ADMIN" }, scope: "full" });
    mocks.getPersonDetail.mockResolvedValue({ staffId: "usr_1", accountId: null });
    mocks.loadPersonCommunications.mockResolvedValue({ rows: [], limit: 2000, hasMore: false, types: [] });
    expect((await exportPerson(request("?since=2026-12-01"), personContext)).status).toBe(200);
    expect(mocks.loadPersonCommunications).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u" }),
      expect.objectContaining({ staffId: "usr_1" }),
      expect.objectContaining({ surface: "PERSON_COMMUNICATIONS_EXPORT", filters: { type: "", delivery: "", since: "2026-12-01", until: "" } }),
    );
  });
});
