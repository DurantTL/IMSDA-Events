import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const prisma = {
  attendeeAccount: { findUnique: vi.fn(), findFirst: vi.fn() },
  clubRosterMember: { findMany: vi.fn() },
  clubDirectorGrant: { findMany: vi.fn() },
  messageOutbox: { create: vi.fn(), findUnique: vi.fn() },
};
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prisma }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://example.test" }) }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn(), logInfo: vi.fn() }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => true,
  getAccountEmailSender: () => ({ name: "IMAdventist", address: "no-reply@example.test", replyTo: null }),
}));
const processQueue = vi.fn();
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: (input: unknown) => processQueue(input) }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "IMAdventist" }) }));
const matched = vi.fn();
vi.mock("@/modules/youth-accounts/roster-match", () => ({ matchedMinorRows: () => matched() }));
const minor = vi.fn();
vi.mock("@/modules/youth-accounts/gate", () => ({ isMinorYouth: () => minor() }));

const { sendSupportReplyEmail } = await import("@/modules/support/support-reply-email");

const account = (youth: object | null) => ({ id: "a1", email: "kid@example.test", displayName: "Sam Sample", youthMatchClearedAt: null, linkedUser: null, youthAccount: youth });
const youthRow = { sealedBirthDate: "sealed", parentEmail: "parent@example.test", personId: "p1", organizationId: "o1" };
const reply = (youthCheck: { accountId: string | null; email: string | null } | null) => sendSupportReplyEmail({
  reportId: "r1", replyId: "y1", reference: "P-1", reply: "See you Sunday.", completed: false,
  recipient: "kid@example.test", canReadOnline: true, youthCheck,
});
const sentTo = () => prisma.messageOutbox.create.mock.calls.map(([input]) => input.data.recipientEmail);
const bodies = () => prisma.messageOutbox.create.mock.calls.map(([input]) => input.data.bodyTextSnapshot as string);

beforeEach(() => {
  vi.clearAllMocks();
  let next = 0;
  prisma.messageOutbox.create.mockImplementation(async () => ({ id: `m${++next}` }));
  processQueue.mockImplementation(async ({ messageIds }: { messageIds: string[] }) => ({ sentIds: messageIds, failedIds: [] }));
  prisma.attendeeAccount.findUnique.mockResolvedValue(account(youthRow));
  prisma.attendeeAccount.findFirst.mockResolvedValue(null);
  prisma.clubRosterMember.findMany.mockResolvedValue([]);
  prisma.clubDirectorGrant.findMany.mockResolvedValue([]);
  matched.mockResolvedValue([]);
  minor.mockReturnValue(true);
});

describe("youth director replies to someone under 18", () => {
  it("copies the parent first and tells the sender", async () => {
    await expect(reply({ accountId: "a1", email: null })).resolves.toEqual({ email: "sent", copiedTo: "parent" });
    expect(sentTo()).toEqual(["parent@example.test", "kid@example.test"]);
    expect(bodies()[0]).toContain("Sam Sample is under 18");
    expect(bodies()[0]).toContain("> See you Sunday.");
    expect(bodies()[1]).toContain("also went to your parent or guardian");
  });

  it("copies the club director when no parent address is on file", async () => {
    prisma.attendeeAccount.findUnique.mockResolvedValue(account({ ...youthRow, parentEmail: null }));
    prisma.clubDirectorGrant.findMany.mockResolvedValue([{ attendeeAccount: { email: "director@example.test" } }]);
    await expect(reply({ accountId: "a1", email: null })).resolves.toEqual({ email: "sent", copiedTo: "director" });
    expect(sentTo()).toEqual(["director@example.test", "kid@example.test"]);
  });

  it("emails nothing when no adult can be copied", async () => {
    prisma.attendeeAccount.findUnique.mockResolvedValue(account({ ...youthRow, parentEmail: null }));
    await expect(reply({ accountId: "a1", email: null })).resolves.toEqual({ email: "held", copiedTo: null });
    expect(prisma.messageOutbox.create).not.toHaveBeenCalled();
  });

  it("holds the sender's email when the adult's copy fails", async () => {
    processQueue.mockImplementation(async ({ messageIds }: { messageIds: string[] }) => ({ sentIds: [], failedIds: messageIds }));
    await expect(reply({ accountId: "a1", email: null })).resolves.toEqual({ email: "held", copiedTo: null });
    expect(sentTo()).toEqual(["parent@example.test"]);
  });

  it("emails nothing when the age check fails", async () => {
    prisma.attendeeAccount.findUnique.mockRejectedValue(new Error("down"));
    await expect(reply({ accountId: "a1", email: null })).resolves.toEqual({ email: "held", copiedTo: null });
    expect(prisma.messageOutbox.create).not.toHaveBeenCalled();
  });

  it("recognizes a youth on a roster without a youth account", async () => {
    prisma.attendeeAccount.findUnique.mockResolvedValue(account(null));
    matched.mockResolvedValue([{ personId: "p1", organizationId: "o1" }]);
    prisma.clubRosterMember.findMany.mockResolvedValue([{ organizationId: "o1", parents: [{ email: "mum@example.test" }], guardians: [] }]);
    await expect(reply({ accountId: "a1", email: null })).resolves.toEqual({ email: "sent", copiedTo: "parent" });
    expect(sentTo()).toEqual(["mum@example.test", "kid@example.test"]);
  });

  it("sends an adult only their own reply", async () => {
    minor.mockReturnValue(false);
    await expect(reply({ accountId: "a1", email: null })).resolves.toEqual({ email: "sent", copiedTo: null });
    expect(sentTo()).toEqual(["kid@example.test"]);
  });

  it("does not check requests for other teams", async () => {
    await expect(reply(null)).resolves.toEqual({ email: "sent", copiedTo: null });
    expect(prisma.attendeeAccount.findUnique).not.toHaveBeenCalled();
  });
});
