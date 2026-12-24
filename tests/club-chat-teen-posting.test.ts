import { beforeEach, describe, expect, it, vi } from "vitest";

/** While a group has a member under 18, posting needs three members who can use it, one an adult. Synthetic ids only. */
const mocks = vi.hoisted(() => ({ findMany: vi.fn(), eligibility: vi.fn(), accepted: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ clubChatMembership: { findMany: mocks.findMany } }) }));
vi.mock("@/modules/club-chat/eligibility", () => ({ clubChatEligibility: mocks.eligibility }));
vi.mock("@/modules/club-chat/agreement", () => ({ hasAcceptedAgreement: mocks.accepted }));

import { membersForTeens } from "@/modules/club-chat/group-safety";

const members = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `m${index}`, accountId: `a${index}`, personId: `p${index}`, accountEmail: `m${index}@example.test` }));
const enough = async (teens: string[]) => (await membersForTeens("g1", "PATHFINDER", new Set(teens))) !== null;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.eligibility.mockResolvedValue({ eligible: true });
  mocks.accepted.mockResolvedValue(true);
});

describe("the group safety rule", () => {
  it("never allows a two-person thread", async () => {
    mocks.findMany.mockResolvedValue(members(2));
    expect(await enough(["a1"])).toBe(false);
  });

  it("opens at three members who are eligible and have accepted the agreement", async () => {
    mocks.findMany.mockResolvedValue(members(3));
    expect(await enough(["a2"])).toBe(true);
    mocks.eligibility.mockResolvedValueOnce({ eligible: false, reason: "SCREENING" });
    expect(await enough(["a2"])).toBe(false);
    mocks.accepted.mockResolvedValueOnce(false);
    expect(await enough(["a2"])).toBe(false);
  });

  it("needs an adult among them: teens alone never open it", async () => {
    mocks.findMany.mockResolvedValue(members(4));
    expect(await enough(["a0", "a1", "a2", "a3"])).toBe(false);
    expect(await membersForTeens("g1", "PATHFINDER", new Set(["a0", "a1", "a2"]))).toContain("m3");
  });
});
