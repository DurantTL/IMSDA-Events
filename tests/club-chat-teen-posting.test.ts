import { beforeEach, describe, expect, it, vi } from "vitest";

/** While a group has a member under 18, posting needs three members who can use it. Synthetic ids only. */
const mocks = vi.hoisted(() => ({ findMany: vi.fn(), eligibility: vi.fn(), accepted: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ clubChatMembership: { findMany: mocks.findMany } }) }));
vi.mock("@/modules/club-chat/eligibility", () => ({ clubChatEligibility: mocks.eligibility }));
vi.mock("@/modules/club-chat/agreement", () => ({ hasAcceptedAgreement: mocks.accepted }));

import { hasEnoughMembersForTeens } from "@/modules/club-chat/group-safety";

const members = (count: number) => Array.from({ length: count }, (_, index) => ({ accountId: `a${index}`, personId: `p${index}`, accountEmail: `m${index}@example.test` }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.eligibility.mockResolvedValue({ eligible: true });
  mocks.accepted.mockResolvedValue(true);
});

describe("the group safety rule", () => {
  it("never allows a two-person thread", async () => {
    mocks.findMany.mockResolvedValue(members(2));
    expect(await hasEnoughMembersForTeens("g1", "PATHFINDER")).toBe(false);
  });

  it("opens at three members who are eligible and have accepted the agreement", async () => {
    mocks.findMany.mockResolvedValue(members(3));
    expect(await hasEnoughMembersForTeens("g1", "PATHFINDER")).toBe(true);
    mocks.eligibility.mockResolvedValueOnce({ eligible: false, reason: "SCREENING" });
    expect(await hasEnoughMembersForTeens("g1", "PATHFINDER")).toBe(false);
    mocks.accepted.mockResolvedValueOnce(false);
    expect(await hasEnoughMembersForTeens("g1", "PATHFINDER")).toBe(false);
  });
});
