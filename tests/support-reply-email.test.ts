import { beforeEach, describe, expect, it, vi } from "vitest";

/** What the administrator is told happened to an emailed reply. Synthetic data only. */
vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ create: vi.fn(), findUnique: vi.fn(), process: vi.fn() }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.imsda.test" }) }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ messageOutbox: { create: mocks.create, findUnique: mocks.findUnique } }) }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => true,
  getAccountEmailSender: () => ({ name: "IMAdventist", address: "help@example.test", replyTo: null }),
}));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: mocks.process }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "IMAdventist" }) }));

import { sendSupportReplyEmail } from "@/modules/support/support-reply-email";

const input = { reportId: "pr-1", replyId: "r-1", reference: "P-1", reply: "Fixed.", completed: false, recipient: "sam@example.test", canReadOnline: false };
const result = (sentIds: string[], failedIds: string[]) => ({ sentIds, failedIds, rescheduledIds: [] });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.create.mockResolvedValue({ id: "m-1" });
});

describe("sendSupportReplyEmail", () => {
  it("says sent, failed or queued from what delivery did", async () => {
    mocks.process.mockResolvedValue(result(["m-1"], []));
    expect((await sendSupportReplyEmail(input)).email).toBe("sent");
    mocks.process.mockResolvedValue(result([], ["m-1"]));
    expect((await sendSupportReplyEmail(input)).email).toBe("failed");
    mocks.process.mockResolvedValue(result([], []));
    mocks.findUnique.mockResolvedValue({ status: "PENDING" });
    expect((await sendSupportReplyEmail(input)).email).toBe("queued");
  });

  it("says failed for a suppressed address, which is never sent", async () => {
    mocks.process.mockResolvedValue(result([], []));
    mocks.findUnique.mockResolvedValue({ status: "SUPPRESSED" });
    expect((await sendSupportReplyEmail(input)).email).toBe("failed");
  });

  it("queues nothing without an address", async () => {
    expect((await sendSupportReplyEmail({ ...input, recipient: null })).email).toBe("skipped");
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
