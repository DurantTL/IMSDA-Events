import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/modules/communications/effective-delivery", async () => (await import("./support/effective-delivery-double")).effectiveDeliveryDouble);

vi.mock("server-only", () => ({}));
vi.mock("@/modules/lodging/message-currency", () => ({ lodgingMessageStaleReason: vi.fn() }));

import { processExternalEmailQueue } from "@/modules/communications/email-delivery";
import { EMAIL_HEADER_RULES, EMAIL_WHY_LINES } from "@/modules/communications/email-layout";

/**
 * A club message at the delivery step (#1691): it goes through the one delivery worker, which honours an opt-out of ALL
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
    bodyTextSnapshot: "We meet at 6 pm.\n\nSent by Pat Director for Test Pathfinders through IMAdventist.",
    bodyHtmlSnapshot: null,
    metadata: { trigger: "CLUB_MESSAGE", organizationId: "club-1", itemId: "item-1", itemDate: "2026-11-12" },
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

type Options = { optOut?: "EVENT" | "ALL" | "CLUB" | null; suppressed?: boolean };

function run(state: ReturnType<typeof store>, options: Options = {}) {
  suppressedNow.value = options.suppressed === true;
  const sendEmail = vi.fn(async (...args: [Record<string, unknown>]) => (void args, { provider: "RESEND" as const, providerMessageId: "provider-1" }));
  const findAnnouncementOptOut = vi.fn(async (_email: string, eventId: string, organizationId?: string) => {
    // An event-less message asks with an empty event id and its own club, so only ALL or that club's opt-out can match it.
    expect(eventId).toBe("");
    expect(organizationId).toBe("club-1");
    return options.optOut === "ALL" ? "ALL" as const : options.optOut === "CLUB" ? "CLUB" as const : null;
  });
  issueUnsubscribeToken.mockClear();
  const done = processExternalEmailQueue("event-1", {
    dependencies: {
      configuration,
      now,
      prisma: state.prisma as never,
      sendEmail: sendEmail as never,
      findAnnouncementOptOut,
      isAnnouncementEssential: vi.fn(async () => false),
      issueUnsubscribeToken,
      prepareBodyText: async (input: { bodyText: string; bodyHtml?: string | null }) => ({ bodyText: input.bodyText, bodyHtml: input.bodyHtml ?? null, revokeOnDefinitiveFailure: vi.fn(async () => undefined) }),
    },
  });
  return { sendEmail, findAnnouncementOptOut, done };
}

beforeEach(() => {
  suppressedNow.value = false;
});

describe("club messages at delivery (#1691)", () => {
  it("sends a message to an address that has not opted out and is not suppressed", async () => {
    const state = store();
    const { sendEmail, findAnnouncementOptOut, done } = run(state);
    expect((await done).sentIds).toEqual(["message-1"]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    // Event-less, so the opt-out is looked up with an empty event id and the message's own club.
    expect(findAnnouncementOptOut).toHaveBeenCalledWith("parent@example.test", "", "club-1");
  });

  it("carries an unsubscribe link and the one-click headers that are not tied to an event", async () => {
    const state = store();
    const { sendEmail, done } = run(state);
    await done;
    expect(issueUnsubscribeToken).toHaveBeenCalledWith("parent@example.test", "", "club-1");
    const sent = sendEmail.mock.calls[0]![0] as { listUnsubscribe: { url: string } | null; bodyText: string; bodyHtml: string };
    expect(sent.listUnsubscribe?.url).toMatch(/\/api\/public\/unsubscribe\/club-token-/);
    expect(sent.bodyText).toContain("To stop getting messages from this club, or change what you get: ");
    expect(sent.bodyText).toMatch(/\/unsubscribe\/club-token-/);
    expect(sent.bodyText).not.toMatch(/off the roster/i);
    expect(sent.bodyHtml).toContain("Unsubscribe or change your email preferences");
  });

  it("does not send to an address that opted out of ALL announcements, with its own audit action and note", async () => {
    const state = store();
    const { sendEmail, done } = run(state, { optOut: "ALL" });
    await done;
    expect(sendEmail).not.toHaveBeenCalled();
    expect(state.message.status).toBe("SUPPRESSED");
    expect(String(state.message.lastError)).toMatch(/opted out of all IMAdventist announcements.*club message was not sent/i);
    expect(state.auditRows).toEqual([expect.objectContaining({ action: "CLUB_MESSAGE_SKIPPED_OPTED_OUT", metadata: { messageId: "message-1", scope: "ALL" } })]);
    expect(JSON.stringify(state.auditRows)).not.toContain("parent@example.test");
  });

  it("does not send to an address that opted out of this club's messages, with the club note", async () => {
    const state = store();
    const { sendEmail, done } = run(state, { optOut: "CLUB" });
    await done;
    expect(sendEmail).not.toHaveBeenCalled();
    expect(state.message.status).toBe("SUPPRESSED");
    expect(String(state.message.lastError)).toMatch(/opted out of this club's messages.*club message was not sent/i);
    expect(state.auditRows).toEqual([expect.objectContaining({ action: "CLUB_MESSAGE_SKIPPED_OPTED_OUT", metadata: { messageId: "message-1", scope: "CLUB" } })]);
  });

  it("is not stopped by an opt-out of some event's announcements: only the global opt-out applies", async () => {
    const state = store();
    const { sendEmail, done } = run(state, { optOut: "EVENT" });
    expect((await done).sentIds).toEqual(["message-1"]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("does not send to an address suppressed after a bounce or complaint, and audits ids and the reason only", async () => {
    const state = store();
    const { sendEmail, done } = run(state, { suppressed: true });
    await done;
    expect(sendEmail).not.toHaveBeenCalled();
    expect(state.message.status).toBe("SUPPRESSED");
    expect(state.auditRows).toEqual([expect.objectContaining({ action: "EMAIL_SKIPPED_ADDRESS_SUPPRESSED", metadata: { messageId: "message-1", reason: "HARD_BOUNCE" } })]);
    expect(JSON.stringify(state.auditRows)).not.toContain("parent@example.test");
  });

  it("has a club header and a why line", () => {
    expect(EMAIL_HEADER_RULES.CLUB_MESSAGE).toBe("club");
    expect(EMAIL_WHY_LINES.CLUB_MESSAGE).toMatch(/^You got this because/);
  });
});
