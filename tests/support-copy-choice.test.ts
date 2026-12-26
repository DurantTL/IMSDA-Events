import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const prisma = {
  problemReport: { findFirst: vi.fn(), update: vi.fn() },
  problemReportReply: { create: vi.fn() },
  attendeeAccount: { findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  $transaction: vi.fn(),
};
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prisma }));
vi.mock("@/lib/logger", async (original) => ({ ...await original<typeof import("@/lib/logger")>(), logError: vi.fn() }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/operations/alerting", () => ({ dispatchUnsuppressedAlert: vi.fn() }));
vi.mock("@/modules/support/support-team-email", () => ({ notifySupportTeam: vi.fn() }));
const youth = { findSupportYouth: vi.fn(), supportCopyRefusal: vi.fn() };
vi.mock("@/modules/support/support-youth", () => youth);
const getCurrentSession = vi.fn();
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: () => getCurrentSession() }));
const scopeFor = vi.fn();
vi.mock("@/modules/support/support-access", () => ({ supportScopeFor: () => scopeFor() }));

const { POST } = await import("@/app/api/admin/problem-reports/[reportId]/replies/route");
const { addTeamReply, listSupportCopyAdults } = await import("@/modules/support/problem-reports");
const { GET } = await import("@/app/api/admin/problem-reports/[reportId]/copy-adults/route");

const report = (extra: object = {}) => ({ number: 1, email: "kid@example.test", userId: null, attendeeAccountId: null, status: "OPEN", team: "YOUTH", supportCopyTo: null, ...extra });
const answer = (copyTo?: string) => addTeamReply({ reportId: "r1", actorUserId: "u1", scope: ["YOUTH"], message: "Hello", complete: false, copyTo });
const call = () => GET(new Request("https://example.test"), { params: Promise.resolve({ reportId: "r1" }) });

beforeEach(() => {
  vi.clearAllMocks();
  prisma.$transaction.mockImplementation(async (run: (tx: typeof prisma) => unknown) => run(prisma));
  prisma.problemReport.findFirst.mockResolvedValue(report());
  prisma.problemReportReply.create.mockResolvedValue({ id: "y1" });
  youth.findSupportYouth.mockResolvedValue({ name: "Sam", adults: [{ email: "mum@example.test", relation: "parent" }] });
  getCurrentSession.mockResolvedValue({ user: { id: "u1" } });
  scopeFor.mockResolvedValue(["YOUTH"]);
});

describe("the chosen adult stays with the request", () => {
  it("is saved with the reply", async () => {
    await expect(answer("Pastor@example.test")).resolves.toMatchObject({ copyTo: "pastor@example.test" });
    expect(prisma.problemReport.update.mock.calls[0][0].data.supportCopyTo).toBe("pastor@example.test");
  });

  it("is used again when a later reply makes no choice", async () => {
    prisma.problemReport.findFirst.mockResolvedValue(report({ supportCopyTo: "pastor@example.test" }));
    await expect(answer()).resolves.toMatchObject({ copyTo: "pastor@example.test" });
    expect(prisma.problemReport.update.mock.calls[0][0].data).not.toHaveProperty("supportCopyTo");
  });

  it("goes back to automatic only when the replier says so", async () => {
    prisma.problemReport.findFirst.mockResolvedValue(report({ supportCopyTo: "pastor@example.test" }));
    await expect(answer("automatic")).resolves.toMatchObject({ copyTo: null });
    expect(prisma.problemReport.update.mock.calls[0][0].data.supportCopyTo).toBeNull();
  });
});

describe("the list of adults", () => {
  it("is for youth director requests only", async () => {
    prisma.problemReport.findFirst.mockResolvedValue(report({ team: "CLUBS" }));
    await expect(listSupportCopyAdults({ reportId: "r1", scope: "all" })).resolves.toBeNull();
    expect((await call()).status).toBe(404);
  });

  it("is refused signed out and without a support role", async () => {
    getCurrentSession.mockResolvedValue({ user: null });
    expect((await call()).status).toBe(401);
    getCurrentSession.mockResolvedValue({ user: { id: "u2" } });
    scopeFor.mockResolvedValue(null);
    expect((await call()).status).toBe(403);
    expect(youth.findSupportYouth).not.toHaveBeenCalled();
  });

  it("asks only within the viewer's teams and is not cached", async () => {
    const response = await call();
    expect(prisma.problemReport.findFirst.mock.calls[0][0].where).toEqual({ id: "r1", team: { in: ["YOUTH"] } });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ under18: true, adults: [{ email: "mum@example.test", relation: "parent" }] });
  });
});

describe("a refused adult", () => {
  it("is reported on its field and nothing is saved", async () => {
    youth.supportCopyRefusal.mockResolvedValue("That address is listed for a young person. Enter an adult's.");
    const response = await POST(new Request("https://example.test/x", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://example.test" }, body: JSON.stringify({ message: "Hello", copyTo: "kid@example.test" }) }), { params: Promise.resolve({ reportId: "r1" }) });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ field: "copyTo" });
    expect(prisma.problemReportReply.create).not.toHaveBeenCalled();
  });
});
