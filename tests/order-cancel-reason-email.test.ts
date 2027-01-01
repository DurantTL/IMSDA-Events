import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ recipient: vi.fn(), settings: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/communications/message-retention", () => ({ keptByHolds: vi.fn() }));
vi.mock("@/modules/legal-holds/held-records", () => ({ lockHeldRecords: vi.fn() }));
vi.mock("@/modules/lodging/notices", () => ({ lodgingRecipient: mocks.recipient }));
vi.mock("@/modules/communications/effective-delivery", () => ({ loadEventEmailSettings: mocks.settings }));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: vi.fn() }));
vi.mock("@/modules/communications/messaging-repository", () => ({ processQueuedMessageIdsAfterCommit: vi.fn() }));

import { queueEventDecisionEmail } from "@/modules/communications/decision-emails";

const create = vi.fn();
const tx = { messageOutbox: { create }, event: { findUnique: vi.fn().mockResolvedValue({ name: "Camp Meeting" }) } } as never;
const input = {
  eventId: "event-1", templateKey: "DAY_PASS_ORDER_CANCELLED" as const, heading: "Your day pass order was cancelled",
  paragraphs: ["The event team cancelled your day pass order."], reason: "Duplicate order {{x}}", decisionKey: "day-pass-order-cancelled:o1", metadata: {},
};

beforeEach(() => {
  create.mockReset().mockImplementation(({ data }) => Promise.resolve({ id: "m1", status: data.status }));
  mocks.recipient.mockReset().mockResolvedValue(null);
  mocks.settings.mockReset().mockResolvedValue({ deliveryMode: "EXTERNAL_EMAIL", senderName: "Events", senderEmail: "events@example.test", replyToEmail: null });
});

describe("order cancellation email", () => {
  it("sends the buyer the typed reason when there is no registration", async () => {
    await expect(queueEventDecisionEmail(tx, { ...input, registrationId: null, buyer: { email: "Buyer@Example.test", name: "Pat" } })).resolves.toBe("m1");
    const data = create.mock.calls[0]![0].data;
    expect(data).toMatchObject({ recipientEmail: "buyer@example.test", registrationId: null, status: "PENDING", subjectSnapshot: "Your day pass order was cancelled: Camp Meeting" });
    expect(data.bodyTextSnapshot).toContain("Reason:\nDuplicate order { {x} }");
  });

  it("goes to the registration's contact when the order has one", async () => {
    mocks.recipient.mockResolvedValue({ email: "reg@example.test", name: "Sam", eventName: "Camp Meeting" });
    await queueEventDecisionEmail(tx, { ...input, registrationId: "r1", buyer: { email: "other@example.test", name: "Other" } });
    expect(create.mock.calls[0]![0].data).toMatchObject({ recipientEmail: "reg@example.test", registrationId: "r1" });
  });

  it("queues nothing without an address, and holds the message when event email is off", async () => {
    await expect(queueEventDecisionEmail(tx, { ...input, registrationId: null, buyer: null })).resolves.toBeNull();
    expect(create).not.toHaveBeenCalled();
    mocks.settings.mockResolvedValue({ deliveryMode: "DISABLED", senderName: "Events", senderEmail: null, replyToEmail: null });
    await expect(queueEventDecisionEmail(tx, { ...input, registrationId: null, buyer: { email: "buyer@example.test", name: "" } })).resolves.toBeNull();
    expect(create.mock.calls[0]![0].data.status).toBe("SUPPRESSED");
  });
});
