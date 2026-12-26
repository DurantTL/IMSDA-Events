import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const prisma = {
  messageOutbox: { count: vi.fn(), findMany: vi.fn() },
  emailAddressSuppression: { findMany: vi.fn() },
  organization: { findMany: vi.fn() },
};
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prisma }));

import { listFailedEmails } from "@/modules/communications/failed-email-repository";

const base = {
  eventId: null, recipientName: null, subjectSnapshot: "Hi", templateKey: "ACCOUNT_ACTIVATION", recipientKind: "ACCOUNT", status: "FAILED",
  provider: "SES", providerDeliveryStatus: null, providerStatusAt: null, failedAt: new Date("2026-12-10T10:00:00Z"), lastError: "boom",
  metadata: null, updatedAt: new Date("2026-12-10T10:00:00Z"), event: null, registration: null, providerEvents: [],
};

describe("listFailedEmails", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    prisma.emailAddressSuppression.findMany.mockResolvedValue([]);
    prisma.organization.findMany.mockResolvedValue([]);
  });

  it("totals both counts, keeps account email, and flags a capped list", async () => {
    prisma.messageOutbox.count.mockResolvedValueOnce(5).mockResolvedValueOnce(2);
    prisma.messageOutbox.findMany
      .mockResolvedValueOnce([{ ...base, id: "a", recipientEmail: "A@Example.test" }])
      .mockResolvedValueOnce([{
        ...base, id: "b", recipientEmail: "b@example.test", status: "FAILED", providerDeliveryStatus: "BOUNCED", providerStatusAt: new Date("2026-12-11T10:00:00Z"),
        eventId: "e1", templateKey: "REGISTRATION_CONFIRMATION_PAID", recipientKind: "REGISTRANT", event: { name: "Camp" },
        providerEvents: [{ eventType: "ses.bounce.permanent", payload: { bounceType: "Permanent", bounceSubType: "NoSuchUser" } }],
      }]);
    // The first read is for re-enabled addresses (none); the second is what is still not being sent to.
    prisma.emailAddressSuppression.findMany.mockResolvedValueOnce([]).mockResolvedValue([{ normalizedEmail: "a@example.test", reason: "BOUNCE" }]);
    const list = await listFailedEmails(new Date("2026-12-11T12:00:00Z"), 200);
    expect(list.total).toBe(7);
    expect(list.rows.map((row) => row.id)).toEqual(["b", "a"]);
    expect(list.rows[1]).toMatchObject({ eventName: null, suppression: "BOUNCE", deliveryLogHref: null });
    expect(list.rows[0]).toMatchObject({ kind: "BOUNCED", eventName: "Camp", deliveryLogHref: "/communications?event=e1&view=deliveries&status=FAILED" });
    expect(list.rows[0]!.reason).toContain("the mailbox does not exist");
    // Both reads use the shared rule: a recovered original (a later retry was sent) is excluded.
    const wheres = prisma.messageOutbox.count.mock.calls.map((call) => call[0].where);
    for (const where of wheres) expect(where.retries).toEqual({ none: { status: "SENT" } });
  });

  it("gives no resend link for a spam complaint", async () => {
    prisma.messageOutbox.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    prisma.messageOutbox.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{
      ...base, id: "c", recipientEmail: "c@example.test", status: "SENT", providerDeliveryStatus: "COMPLAINED", providerStatusAt: new Date("2026-12-11T09:00:00Z"),
      eventId: "e1", templateKey: "EVENT_ANNOUNCEMENT", recipientKind: "REGISTRANT",
    }]);
    const list = await listFailedEmails(new Date("2026-12-11T12:00:00Z"));
    expect(list.rows[0]).toMatchObject({ kind: "SPAM", deliveryLogHref: null });
  });
});
