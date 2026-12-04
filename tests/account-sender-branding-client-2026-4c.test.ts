import { describe, expect, it, vi } from "vitest";

const outer = vi.hoisted(() => ({ findUnique: vi.fn(async () => ({ shortName: "Outer", productName: "Outer", defaultSenderName: "Outer Sender" })) }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ platformSettings: outer }) }));
vi.mock("@/lib/env", () => ({
  getServerEnv: () => ({ APP_BASE_URL: "https://events.example.test", ACCOUNT_EMAIL_SENDER_ADDRESS: "events@example.test", ACCOUNT_EMAIL_REPLY_TO: undefined }),
}));
vi.mock("@/integrations/email/provider", () => ({ getEmailAvailability: () => ({ deliveryConfigured: true }) }));

import { queueAccountInviteMessage } from "@/modules/communications/account-invite-message";

describe("the account email sender reads the settings on the caller's transaction (#2026)", () => {
  it("names the sender from the transaction's settings and never touches the outer client", async () => {
    const create = vi.fn(async () => ({ id: "message-1" }));
    const tx = {
      platformSettings: { findUnique: vi.fn(async () => ({ productName: "Riverside Events", defaultSenderName: "Riverside Sender" })) },
      messageOutbox: { create },
    };
    await queueAccountInviteMessage(tx as never, {
      recipient: { email: "person@example.test", name: "Pat" },
      content: { subject: "Subject", bodyText: "Body" },
      trigger: "CLUB_INVITE_SENT",
      reference: {},
      idempotencyPrefix: "invite",
      entityId: "entity-1",
    });
    expect(tx.platformSettings.findUnique).toHaveBeenCalledTimes(1);
    expect(outer.findUnique).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ senderNameSnapshot: "Riverside Sender" }) }));
  });
});
