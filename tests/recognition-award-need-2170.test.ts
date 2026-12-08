import { beforeEach, describe, expect, it, vi } from "vitest";

/** #2170: the earned-award need a recognition mark records, and its withdrawal. Synthetic data only. */

const m = vi.hoisted(() => ({
  existing: null as null | { id: string; organizationId?: string; sourceType?: string; sourceId?: string },
  item: { id: "award-1", name: "Memory verse pin" } as null | { id: string; name: string },
  member: { id: "member-1" } as null | { id: string },
  open: null as null | { id: string },
  need: { id: "need-1", organizationId: "club-a", sourceType: "AWARD", sourceId: "award:recognition:assign-1" } as null | { id: string; organizationId: string; sourceType: string; sourceId: string },
  deleted: 1,
  lookups: 0,
  stillThere: null as null | { id: string },
  create: vi.fn(),
  deleteMany: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: m.audit }));
vi.mock("@/modules/honors/completed-honors", () => ({ completedHonorsByPerson: vi.fn() }));
vi.mock("@/modules/club-orders/repository", () => ({
  ClubOrderError: class ClubOrderError extends Error {},
  lockClubOrders: async () => undefined,
  removeDepartedMemberNeeds: vi.fn(),
  auditActorFields: (actor: { userId?: string }) => ({ actorFields: actor.userId ? { actorUserId: actor.userId } : {}, metadata: {} }),
}));
vi.mock("@/lib/prisma", () => {
  const client = {
    clubOrderNeed: {
      findUnique: async (args: { where: { id?: string; sourceType_sourceId?: unknown } }) => (args.where.sourceType_sourceId ? m.existing : args.where.id === "need-1" && m.deleted === 0 && m.lookups++ > 0 ? m.stillThere : m.need),
      findFirst: async () => m.open,
      create: async (args: unknown) => { m.create(args); return { id: "need-1" }; },
      deleteMany: async (args: unknown) => { m.deleteMany(args); return { count: m.deleted }; },
    },
    clubSupplyItem: { findFirst: async () => m.item },
    clubRosterMember: { findFirst: async () => m.member },
    $transaction: async (run: (tx: unknown) => unknown) => run(client),
  };
  return { getPrisma: () => client };
});

import { recordRecognitionAward, withdrawRecognitionAward } from "@/modules/earned-awards/order-source";

const staff = { userId: "staff-1" };
const input = { personId: "person-1", itemId: "award-1", assignmentId: "assign-1", sourceDate: "2027-03-06" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-03-07T12:00:00Z"));
  Object.values(m).forEach((value) => { if (typeof value === "function" && "mockReset" in value) (value as { mockReset: () => void }).mockReset(); });
  m.existing = null; m.item = { id: "award-1", name: "Memory verse pin" }; m.member = { id: "member-1" }; m.open = null;
  m.need = { id: "need-1", organizationId: "club-a", sourceType: "AWARD", sourceId: "award:recognition:assign-1" }; m.deleted = 1; m.stillThere = null; m.lookups = 0;
});

describe("recordRecognitionAward", () => {
  it("creates one NEEDED award need keyed on the mark, links it in the same transaction and audits it", async () => {
    const link = vi.fn();
    expect(await recordRecognitionAward("club-a", input, staff, link)).toBe("need-1");
    expect(m.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ sourceType: "AWARD", sourceId: "award:recognition:assign-1", personId: "person-1", itemId: "award-1", status: "NEEDED", sourceDate: "2027-03-06" }) }));
    expect(link).toHaveBeenCalledWith(expect.anything(), "need-1");
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "CLUB_AWARD_NEEDS_RECORDED" }), expect.anything());
  });

  it("is retry-safe: the same mark again reuses its need and makes no second one", async () => {
    m.existing = { id: "need-9" };
    const link = vi.fn();
    expect(await recordRecognitionAward("club-a", input, staff, link)).toBe("need-9");
    expect(m.create).not.toHaveBeenCalled();
    expect(link).toHaveBeenCalledWith(expect.anything(), "need-9");
  });

  it.each([
    ["the item is not an active earned-award item", () => { m.item = null; }],
    ["the person is not an active member", () => { m.member = null; }],
    ["the member already has it open", () => { m.open = { id: "need-old" }; }],
  ])("records nothing when %s", async (_name, setup) => {
    setup();
    const link = vi.fn();
    expect(await recordRecognitionAward("club-a", input, staff, link)).toBeNull();
    expect(m.create).not.toHaveBeenCalled();
    expect(link).not.toHaveBeenCalled();
  });
});

describe("withdrawRecognitionAward", () => {
  it("removes a need that is still NEEDED, guarded by status, and audits it", async () => {
    expect(await withdrawRecognitionAward({ needId: "need-1", assignmentId: "assign-1" }, staff)).toBe("removed");
    expect(m.deleteMany).toHaveBeenCalledWith({ where: { id: "need-1", organizationId: "club-a", sourceType: "AWARD", status: "NEEDED" } });
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "CLUB_AWARD_NEEDS_REMOVED" }), expect.anything());
  });

  it("finds the need by the mark's key when its link was cleared, and removes it while still NEEDED", async () => {
    m.existing = { id: "need-1", organizationId: "club-a", sourceType: "AWARD", sourceId: "award:recognition:assign-1" };
    expect(await withdrawRecognitionAward({ needId: null, assignmentId: "assign-1" }, staff)).toBe("removed");
    expect(m.deleteMany).toHaveBeenCalledWith({ where: { id: "need-1", organizationId: "club-a", sourceType: "AWARD", status: "NEEDED" } });
  });

  it("keeps a need that is already ordered or handed out", async () => {
    m.deleted = 0;
    m.stillThere = { id: "need-1" };
    expect(await withdrawRecognitionAward({ needId: "need-1", assignmentId: "assign-1" }, staff)).toBe("kept");
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("never reaches a need a recognition did not make", async () => {
    m.need = { id: "need-1", organizationId: "club-a", sourceType: "AWARD", sourceId: "award:hand-made" };
    expect(await withdrawRecognitionAward({ needId: "need-1", assignmentId: "assign-1" }, staff)).toBe("none");
    expect(m.deleteMany).not.toHaveBeenCalled();
  });

  it("answers none for a need that is gone", async () => {
    m.need = null;
    expect(await withdrawRecognitionAward({ needId: "need-1", assignmentId: "assign-1" }, staff)).toBe("none");
  });
});
