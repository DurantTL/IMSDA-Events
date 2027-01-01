import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ recipient: vi.fn(), settings: vi.fn(), kept: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/communications/message-retention", () => ({ keptByHolds: mocks.kept }));
vi.mock("@/modules/legal-holds/held-records", () => ({ lockHeldRecords: vi.fn() }));
vi.mock("@/modules/lodging/notices", () => ({ lodgingRecipient: mocks.recipient }));
vi.mock("@/modules/communications/effective-delivery", () => ({ loadEventEmailSettings: mocks.settings }));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: vi.fn() }));
vi.mock("@/modules/communications/messaging-repository", () => ({ processQueuedMessageIdsAfterCommit: vi.fn() }));

import { queueEventDecisionEmail, removeDayPassCancelEmails } from "@/modules/communications/decision-emails";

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

describe("deleting a day pass cancellation email under a legal hold", () => {
  const row = { id: "m1", recipientEmail: "buyer@example.test", recipientName: "Pat Buyer", subjectSnapshot: "Cancelled", bodyTextSnapshot: "Reason:\nDuplicate of Sam  Sample's order" };
  const run = async (kept: { eventIds?: string[]; emails?: string[]; names?: string[] }) => {
    mocks.kept.mockResolvedValue({ eventIds: [], emails: [], names: [], ...kept });
    const deleteMany = vi.fn();
    const findMany = vi.fn().mockResolvedValueOnce([row]).mockResolvedValue([]);
    await removeDayPassCancelEmails({ messageOutbox: { findMany, deleteMany }, messageProviderEvent: { deleteMany: vi.fn() }, messageDeliveryAttempt: { deleteMany: vi.fn() } } as never, "event-1", ["o1"]);
    return deleteMany.mock.calls.length;
  };

  it("keeps it for a held event, a held address or a held name in the text", async () => {
    await expect(run({ eventIds: ["event-1"] })).resolves.toBe(0);
    await expect(run({ emails: ["buyer@example.test"] })).resolves.toBe(0);
    await expect(run({ names: ["sam sample"] })).resolves.toBe(0);
    await expect(run({ names: ["someone else"] })).resolves.toBe(1);
  });
});
