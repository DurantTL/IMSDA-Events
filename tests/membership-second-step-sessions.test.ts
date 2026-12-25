import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  membershipFindFirst: vi.fn(),
  membershipFindUnique: vi.fn(),
  membershipUpdate: vi.fn(),
  sessionUpdateMany: vi.fn(),
  enrollmentFindUnique: vi.fn(),
}));

const client = {
  eventMembership: {
    findFirst: mocks.membershipFindFirst,
    findUnique: mocks.membershipFindUnique,
    findMany: async () => [],
    count: async () => 1,
    update: mocks.membershipUpdate,
    create: async () => ({ id: "m1" }),
  },
  user: { findUnique: async () => ({ id: "u9", displayName: "Synthetic Staffer", credential: { id: "c1" } }) },
  userSession: { updateMany: mocks.sessionUpdateMany },
  userMfaEnrollment: { findUnique: mocks.enrollmentFindUnique },
  $queryRaw: async () => [{ permissions: [] }],
  $transaction: (work: (tx: unknown) => unknown) => work(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));

import { addStaffMembership, updateStaffMembership } from "@/modules/access/membership-repository";

const membership = (status: "ACTIVE" | "INACTIVE") => ({
  id: "m1", eventId: "e1", userId: "u9", role: "READ_ONLY_STAFF", status, permissions: [],
  user: { displayName: "Synthetic Staffer", email: "staffer@example.test" },
});
const input = { email: "staffer@example.test", displayName: "Synthetic Staffer", role: "READ_ONLY_STAFF" as const };
const ended = { where: { userId: "u9", revokedAt: null }, data: { revokedAt: expect.any(Date) } };
const add = (actor: string) => addStaffMembership("e1", actor, input).catch(() => undefined);
const reactivate = (actor: string) => updateStaffMembership("e1", "m1", actor, { role: "READ_ONLY_STAFF", status: "ACTIVE" }).catch(() => undefined);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.membershipFindUnique.mockResolvedValue(null);
  mocks.membershipFindFirst.mockResolvedValue(membership("INACTIVE"));
  mocks.membershipUpdate.mockResolvedValue(membership("ACTIVE"));
  mocks.enrollmentFindUnique.mockResolvedValue(null);
});

describe("sessions when an event membership becomes active (#456)", () => {
  it.each([
    ["created", () => add("admin-1")],
    ["re-added", async () => { mocks.membershipFindUnique.mockResolvedValue(membership("INACTIVE")); await add("admin-1"); }],
    ["reactivated", () => reactivate("admin-1")],
  ])("ends open sessions when a membership is %s and there is no authenticator", async (_name, act) => {
    await act();
    expect(mocks.sessionUpdateMany).toHaveBeenCalledWith(ended);
  });

  it("keeps sessions for someone with a confirmed authenticator", async () => {
    mocks.enrollmentFindUnique.mockResolvedValue({ status: "ACTIVE" });
    await add("admin-1");
    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
  });

  it("never ends the actor's own session", async () => {
    await add("u9");
    await reactivate("u9");
    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
  });

  it("leaves sessions alone when the membership was already active", async () => {
    mocks.membershipFindFirst.mockResolvedValue(membership("ACTIVE"));
    await reactivate("admin-1");
    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
  });
});
