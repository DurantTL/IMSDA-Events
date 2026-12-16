import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/modules/communications/effective-delivery", async () => (await import("./support/effective-delivery-double")).effectiveDeliveryDouble);

vi.mock("server-only", () => ({}));
vi.mock("@/modules/lodging/message-currency", () => ({ lodgingMessageStaleReason: vi.fn() }));
vi.mock("@/modules/communications/account-email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/communications/account-email")>()),
  getAccountEmailSender: () => ({ name: "IMAdventist", address: "events@imsda.org", replyTo: null }),
}));

import { processAccountEmailQueue } from "@/modules/communications/email-delivery";

/**
 * A club's block email at the real delivery step (#2190, step 5): the account queue runs with its own body preparation
 * (no stub), so the block HTML stored with the row must reach the provider, and an opt-out or suppression still stops it.
 *
 * Harness follows the club message delivery test (#1691). Its notes: a club message (#1691): it goes through the one delivery worker, which honours an opt-out of ALL
 * IMAdventist announcements (never an event-scoped one) with its own audit action and note, and an address suppressed
 * after a bounce or complaint. Synthetic
 * rows, fake database and fake provider, so nothing is sent anywhere. The harness follows the club registration
 * reminder delivery test (#164).
 */

const configuration = { apiKey: "re_test_only", apiUrl: "https://api.resend.test" };
const now = () => new Date("2026-11-10T15:00:00.000Z");

const suppressedNow = { value: false };
const issueUnsubscribeToken = vi.fn(async (...args: [string, string]) => (void args, "club-token-abcdefghijklmnopqrstuvwxyz0123456789"));

type Row = Record<string, unknown> & { id: string; status: string };

function store() {
  const message: Row = {
    id: "message-1",
    eventId: null,
    accountUserId: null,
    accountAttendeeId: null,
    templateKey: "CLUB_MESSAGE",
    registrationId: null,
    recipientKind: "ACCOUNT",
    recipientEmail: "parent@example.test",
    senderNameSnapshot: "IMAdventist",
    senderEmailSnapshot: "events@imsda.org",
    replyToEmailSnapshot: null,
    subjectSnapshot: "Test Pathfinders: Meeting moved",
    bodyTextSnapshot: "Pathfinder news\n\nMeeting is Tuesday.",
    bodyHtmlSnapshot: "<h2>Pathfinder news</h2><p>Meeting is <strong>Tuesday</strong>.</p>",
    metadata: { trigger: "CLUB_MESSAGE", organizationId: "club-1", blockEmail: true },
    status: "PENDING",
    attemptCount: 0,
    availableAt: new Date("2026-11-10T15:00:00.000Z"),
    lockedAt: null,
    lockToken: null,
  };
  const auditRows: Array<Record<string, unknown>> = [];
  const messageOutbox = {
    findMany: vi.fn(async () => []),
    findFirst: vi.fn(async () => (message.status === "PENDING" && (message.availableAt as Date) <= now() ? { ...message, attachment: null, files: [] } : null)),
    updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      if (where.id !== message.id || (where.status && where.status !== message.status)) return { count: 0 };
      if ("lockToken" in where && where.lockToken !== message.lockToken) return { count: 0 };
      Object.assign(message, data);
      return { count: 1 };
    }),
    update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(message, data)),
  };
  const tx = {
    messageOutbox,
    messageDeliveryAttempt: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
      findFirst: vi.fn(async () => null),
      aggregate: vi.fn(async () => ({ _max: { attemptNumber: null } })),
    },
    messageProviderEvent: { updateMany: vi.fn(async () => ({ count: 0 })), findFirst: vi.fn(async () => null) },
    clubFormLink: { updateMany: vi.fn(async () => ({ count: 0 })) },
    healthRecordLink: { updateMany: vi.fn(async () => ({ count: 0 })) },
  };
  const prisma = {
    eventMessageSettings: { findUnique: vi.fn(async () => ({ deliveryMode: "EXTERNAL_EMAIL", senderEmail: "events@imsda.org" })) },
    messageOutbox,
    emailAddressSuppression: { findFirst: vi.fn(async () => (suppressedNow.value ? { reason: "HARD_BOUNCE", suppressedAt: new Date("2026-11-01T00:00:00.000Z") } : null)) },
    invoiceDeliveryRecipient: { findFirst: vi.fn(async () => null) },
    auditLog: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { auditRows.push(data); }) },
    $transaction: vi.fn(async (operation: (client: typeof tx) => unknown) => operation(tx)),
  };
  return { prisma, message, auditRows };
}

type Options = { optOut?: "ALL" | "CLUB" | null; suppressed?: boolean };

function run(state: ReturnType<typeof store>, options: Options = {}) {
  suppressedNow.value = options.suppressed === true;
  const sendEmail = vi.fn(async (...args: [Record<string, unknown>]) => (void args, { provider: "RESEND" as const, providerMessageId: "provider-1" }));
  const findAnnouncementOptOut = vi.fn(async () => (options.optOut === "ALL" ? "ALL" as const : options.optOut === "CLUB" ? "CLUB" as const : null));
  // No prepareBodyText here: the real account email body preparation runs.
  const done = processAccountEmailQueue({
    dependencies: {
      configuration,
      now,
      prisma: state.prisma as never,
      sendEmail: sendEmail as never,
      findAnnouncementOptOut,
      isAnnouncementEssential: vi.fn(async () => false),
      issueUnsubscribeToken,
    },
  });
  return { sendEmail, done };
}

beforeEach(() => {
  suppressedNow.value = false;
});

describe("a club block email at delivery (#2190)", () => {
  it("hands the provider the block HTML and the plain text, with the unsubscribe link", async () => {
    const state = store();
    const { sendEmail, done } = run(state);
    expect((await done).sentIds).toEqual(["message-1"]);
    const sent = sendEmail.mock.calls[0]![0] as { bodyHtml: string; bodyText: string };
    expect(sent.bodyHtml).toContain("<h2>Pathfinder news</h2>");
    expect(sent.bodyHtml).toContain("<strong>Tuesday</strong>");
    expect(sent.bodyHtml).toContain("Unsubscribe or change your email preferences");
    expect(sent.bodyText).toContain("Meeting is Tuesday.");
    expect(sent.bodyText).toMatch(/\/unsubscribe\/club-token-/);
  });

  it.each(["ALL", "CLUB"] as const)("does not send to an address that opted out (%s)", async (optOut) => {
    const state = store();
    const { sendEmail, done } = run(state, { optOut });
    await done;
    expect(sendEmail).not.toHaveBeenCalled();
    expect(state.message.status).toBe("SUPPRESSED");
    expect(state.auditRows).toEqual([expect.objectContaining({ action: "CLUB_MESSAGE_SKIPPED_OPTED_OUT" })]);
  });

  it("does not send to a suppressed address", async () => {
    const state = store();
    const { sendEmail, done } = run(state, { suppressed: true });
    await done;
    expect(sendEmail).not.toHaveBeenCalled();
    expect(state.message.status).toBe("SUPPRESSED");
  });
});
