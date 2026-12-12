import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/modules/communications/effective-delivery", async () => (await import("./support/effective-delivery-double")).effectiveDeliveryDouble);

vi.mock("server-only", () => ({}));
vi.mock("@/modules/lodging/message-currency", () => ({ lodgingMessageStaleReason: vi.fn() }));

import { processExternalEmailQueue } from "@/modules/communications/email-delivery";
import { EMAIL_HEADER_RULES, EMAIL_WHY_LINES } from "@/modules/communications/email-layout";

/**
 * A youth director message at the delivery step (#1685): it goes through the one delivery worker, which honours an opt-out of ALL
 * IMAdventist announcements (never an event-scoped one) with its own audit action and note, and an address suppressed
 * after a bounce or complaint. Synthetic
 * rows, fake database and fake provider, so nothing is sent anywhere. The harness follows the club registration
 * reminder delivery test (#164).
 */

const configuration = { apiKey: "re_test_only", apiUrl: "https://api.resend.test" };
const now = () => new Date("2026-11-10T15:00:00.000Z");

const suppressedNow = { value: false };
const consentHeld = { value: true };
const issueUnsubscribeToken = vi.fn(async (...args: [string, string]) => (void args, "club-token-abcdefghijklmnopqrstuvwxyz0123456789"));

type Row = Record<string, unknown> & { id: string; status: string };

function store() {
  const message: Row = {
    id: "message-1",
    eventId: null,
    accountUserId: null,
    accountAttendeeId: null,
    templateKey: "YOUTH_DIRECTOR_MESSAGE",
    registrationId: null,
    recipientKind: "ACCOUNT",
    recipientEmail: "parent@example.test",
    senderNameSnapshot: "IMAdventist",
    senderEmailSnapshot: "events@imsda.org",
    replyToEmailSnapshot: null,
    subjectSnapshot: "Youth director: Fall camp",
    bodyTextSnapshot: "We meet at 6 pm.\n\nSent by Pat Director for the conference youth ministry through IMAdventist.",
    bodyHtmlSnapshot: null,
    metadata: { trigger: "YOUTH_DIRECTOR_MESSAGE", accountEmail: true, youthDirectorMessageId: "ydm-1", rosterMemberIds: ["youth-1"] },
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
    clubRosterMember: { count: vi.fn(async () => (consentHeld.value ? 1 : 0)) },
    eventMessageSettings: { findUnique: vi.fn(async () => ({ deliveryMode: "EXTERNAL_EMAIL", senderEmail: "events@imsda.org" })) },
    messageOutbox,
    emailAddressSuppression: { findFirst: vi.fn(async () => (suppressedNow.value ? { reason: "HARD_BOUNCE", suppressedAt: new Date("2026-11-01T00:00:00.000Z") } : null)) },
    invoiceDeliveryRecipient: { findFirst: vi.fn(async () => null) },
    auditLog: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { auditRows.push(data); }) },
    $transaction: vi.fn(async (operation: (client: typeof tx) => unknown) => operation(tx)),
  };
  return { prisma, message, auditRows };
}

type Options = { optOut?: "ALL" | null; suppressed?: boolean };

function run(state: ReturnType<typeof store>, options: Options = {}) {
  suppressedNow.value = options.suppressed === true;
  const sendEmail = vi.fn(async (...args: [Record<string, unknown>]) => (void args, { provider: "RESEND" as const, providerMessageId: "provider-1" }));
  const findAnnouncementOptOut = vi.fn(async (_email: string, eventId: string, organizationId?: string) => {
    // An event-less message asks with an empty event id and its own club, so only ALL or that club's opt-out can match it.
    expect(eventId).toBe("");
    // No club: only an opt-out of ALL announcements can match it.
    expect(organizationId).toBeUndefined();
    return options.optOut === "ALL" ? "ALL" as const : null;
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
  consentHeld.value = true;
});

describe("youth director messages at delivery (#1685)", () => {
  it("sends to an address that has not opted out, with an unsubscribe link that is not tied to an event or a club", async () => {
    const state = store();
    const { sendEmail, findAnnouncementOptOut, done } = run(state);
    expect((await done).sentIds).toEqual(["message-1"]);
    expect(findAnnouncementOptOut).toHaveBeenCalledWith("parent@example.test", "");
    expect(issueUnsubscribeToken).toHaveBeenCalledWith("parent@example.test", "");
    const sent = sendEmail.mock.calls[0]![0] as { listUnsubscribe: { url: string } | null; bodyText: string; bodyHtml: string };
    expect(sent.listUnsubscribe?.url).toMatch(/\/api\/public\/unsubscribe\/club-token-/);
    expect(sent.bodyText).toContain("To stop all announcements and reminders from the conference, or change what you get: ");
    expect(sent.bodyHtml).toContain("Unsubscribe or change your email preferences");
    expect(sent.bodyHtml).toContain("agreed that the conference youth director may contact you directly");
    expect(sent.bodyHtml).toContain("any parent can ask the club director to remove it");
  });

  it("does not send to an address that opted out of announcements, with its own audit action", async () => {
    const state = store();
    const { sendEmail, done } = run(state, { optOut: "ALL" });
    await done;
    expect(sendEmail).not.toHaveBeenCalled();
    expect(state.message.status).toBe("SUPPRESSED");
    expect(state.message.lastError).toContain("youth director message was not sent");
    expect(state.auditRows).toHaveLength(1);
    expect(state.auditRows[0]).toMatchObject({ action: "YOUTH_DIRECTOR_MESSAGE_SKIPPED_OPTED_OUT", entityId: "message-1" });
    expect(JSON.stringify(state.auditRows)).not.toContain("parent@example.test");
  });

  it("does not send to an address suppressed after a bounce or complaint", async () => {
    const state = store();
    const { sendEmail, done } = run(state, { suppressed: true });
    await done;
    expect(sendEmail).not.toHaveBeenCalled();
    expect(state.message.status).toBe("SUPPRESSED");
  });

  it("does not send when no youth behind the address still agrees (a retry after consent was removed), and says so in its own audit entry", async () => {
    const state = store();
    consentHeld.value = false;
    const { sendEmail, done } = run(state);
    await done;
    expect(sendEmail).not.toHaveBeenCalled();
    expect(state.message.status).toBe("SUPPRESSED");
    expect(state.message.lastError).toContain("no longer agrees to direct contact");
    expect(state.auditRows).toEqual([expect.objectContaining({ action: "YOUTH_DIRECTOR_MESSAGE_SKIPPED_NO_CONSENT", entityId: "message-1" })]);
    expect(JSON.stringify(state.auditRows)).not.toContain("parent@example.test");
  });

  it("does not send a row that records no youth", async () => {
    const state = store();
    state.message.metadata = { trigger: "YOUTH_DIRECTOR_MESSAGE", accountEmail: true };
    const { sendEmail, done } = run(state);
    await done;
    expect(sendEmail).not.toHaveBeenCalled();
    expect(state.message.status).toBe("SUPPRESSED");
  });

  it("has a header context and a why line that names the consent", () => {
    expect(EMAIL_HEADER_RULES.YOUTH_DIRECTOR_MESSAGE).toBe("club");
    expect(EMAIL_WHY_LINES.YOUTH_DIRECTOR_MESSAGE).toMatch(/agreed that the conference youth director may contact you directly/);
    expect(EMAIL_WHY_LINES.YOUTH_DIRECTOR_MESSAGE).not.toMatch(/account profile|any time/i);
  });
});
