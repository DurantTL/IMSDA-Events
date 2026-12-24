import { beforeEach, describe, expect, it, vi } from "vitest";

/** One year, and an open report holds its message. Synthetic only. */
const mocks = vi.hoisted(() => ({ count: vi.fn(), deleteMany: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({ $transaction: async (run: (tx: unknown) => unknown) => run({ clubChatReport: { count: mocks.count }, clubChatMessage: { deleteMany: mocks.deleteMany } }) }),
}));

import { deleteExpiredClubChatMessages } from "@/modules/club-chat/retention";

beforeEach(() => {
  mocks.count.mockResolvedValue(1);
  mocks.deleteMany.mockResolvedValue({ count: 3 });
});

describe("club group message retention", () => {
  it("erases messages older than a year, except ones with an open report, and returns counts only", async () => {
    expect(await deleteExpiredClubChatMessages(new Date("2027-06-15T12:00:00Z"))).toEqual({ chatMessages: 3, chatReports: 1 });
    const where = { createdAt: { lt: new Date("2026-06-15T12:00:00Z") }, reports: { none: { status: "OPEN" } } };
    expect(mocks.deleteMany).toHaveBeenCalledWith({ where });
    expect(mocks.count).toHaveBeenCalledWith({ where: { message: where } });
  });
});
