import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  create: vi.fn(),
  queue: vi.fn(),
  deliver: vi.fn(),
}));

const sent = {
  id: "order-1", clubYear: "2026-27", status: "SUBMITTED", patchesToExchange: 0, itemsTotalCents: 250, postageCents: null,
  submittedAt: new Date("2026-10-01T12:00:00Z"), filledAt: null, cancelledAt: null, cancelledReason: null, addedToStock: false,
  lines: [{ itemId: "item-1", itemName: "Sample Pin", quantity: 2, unitPriceCents: 125 }],
};

const tx = { $executeRaw: vi.fn(), conferenceClubOrder: { findFirst: mocks.findFirst, create: mocks.create } };
const client = {
  conferenceClubOrder: tx.conferenceClubOrder,
  $transaction: (work: (db: unknown) => unknown) => work(tx),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/modules/club-orders/conference-email", () => ({
  queueConferenceOrderEmails: mocks.queue,
  deliverConferenceOrderEmails: mocks.deliver,
  resolveConferenceOrdersEmail: () => "orders@example.test",
}));

import { submitConferenceOrder } from "@/modules/club-orders/conference-repository";

beforeEach(() => vi.clearAllMocks());

describe("sending a conference order again", () => {
  it("returns the order already recorded for that request id, with no new order or email", async () => {
    mocks.findFirst.mockResolvedValue(sent);
    const order = await submitConferenceOrder("club-1", { quantities: { "item-1": 2 }, clientRequestId: "send-0001" }, { accountId: "account-1" });
    expect(order.id).toBe("order-1");
    expect(mocks.findFirst.mock.calls[0]![0].where).toEqual({ organizationId: "club-1", clientRequestId: "send-0001" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.queue).not.toHaveBeenCalled();
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
});
