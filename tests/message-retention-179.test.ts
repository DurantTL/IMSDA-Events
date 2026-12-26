import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLUB_MESSAGE_RETENTION_NOTE,
  isRemovedMessage,
  MESSAGE_RETENTION_NOTE,
  messageRetentionCutoffDay,
  REMOVED_MESSAGE_SUBJECT,
} from "@/modules/communications/message-retention-domain";
import { canResendConfirmationMessage } from "@/components/registration-communications-panel";

import { BAPTISM_FOLLOW_UP_TEMPLATE_KEY } from "@/modules/baptism-follow-up/domain";
import { planEmailStatus } from "@/modules/club-payments/charge-repository";
import { deleteExpiredMessageHistory, EVENT_EMAIL_TEMPLATE_KEYS } from "@/modules/communications/message-retention";
import { PARENT_SIGNUP_DECLINED_TEMPLATE_KEY, PARENT_SIGNUP_RECEIVED_TEMPLATE_KEY, queueParentReceivedEmail } from "@/modules/parent-signups/email";
import { STAFF_DRAFT_LINK_TEMPLATE_KEY } from "@/modules/staff-registration-drafts/link-email";
import { VISITING_CLUB_INVITE_TEMPLATE_KEY } from "@/modules/visiting-clubs/email";

const mocks = vi.hoisted(() => ({ getPrisma: vi.fn(), writeAuditLog: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/legal-holds/held-records", () => ({
  lockHeldRecords: vi.fn(async () => ({ eventIds: new Set(), personIds: new Set(), people: [] })),
  loadHeldRecords: vi.fn(),
}));

beforeEach(() => vi.clearAllMocks());

// The boundaries against real rows (each event's own clock, no event, waiting messages, legal holds, copies, bounces and
// invoices) are proved by scripts/verify-message-retention.ts and scripts/verify-invoice-delivery.ts.
describe("message history retention (#179)", () => {
  it("counts one year back by the conference calendar day", () => {
    expect(messageRetentionCutoffDay(new Date("2027-06-15T12:00:00Z"), "America/Chicago")).toBe("2026-06-15");
    // Just after midnight UTC is still the evening before in Central time.
    expect(messageRetentionCutoffDay(new Date("2027-06-15T03:00:00Z"), "America/Chicago")).toBe("2026-06-14");
    // A leap day counts back to February 28, keeping a day longer.
    expect(messageRetentionCutoffDay(new Date("2028-02-29T12:00:00Z"), "America/Chicago")).toBe("2027-02-28");
  });

  it("never offers to resend a message whose content was removed", () => {
    const row = { templateKey: "REGISTRATION_CONFIRMATION_PAID" as const, retryOfMessageId: null, status: "SENT" as const };
    expect(canResendConfirmationMessage({ ...row, subject: "Your registration" })).toBe(true);
    expect(canResendConfirmationMessage({ ...row, subject: REMOVED_MESSAGE_SUBJECT })).toBe(false);
    expect(isRemovedMessage({ subjectSnapshot: REMOVED_MESSAGE_SUBJECT })).toBe(true);
  });

  it("tells staff in one sentence", () => {
    expect(MESSAGE_RETENTION_NOTE).toContain("one year");
  });

  it("treats every event email queued without an event as one", () => {
    expect(EVENT_EMAIL_TEMPLATE_KEYS).toEqual(expect.arrayContaining([
      BAPTISM_FOLLOW_UP_TEMPLATE_KEY, PARENT_SIGNUP_RECEIVED_TEMPLATE_KEY, PARENT_SIGNUP_DECLINED_TEMPLATE_KEY,
      STAFF_DRAFT_LINK_TEMPLATE_KEY, VISITING_CLUB_INVITE_TEMPLATE_KEY,
    ]));
  });

  it("records the event on a new sign-up email, which outlives the sign-up", async () => {
    const create = vi.fn().mockResolvedValue({ id: "message-1" });
    await queueParentReceivedEmail({ messageOutbox: { create } } as never, {
      submissionId: "submission-1", eventId: "event-1", email: "parent@example.test", name: "Pat", clubName: "Club", eventName: "Event",
    });
    for (const call of create.mock.calls) expect(call[0].data.metadata).toMatchObject({ eventId: "event-1", submissionId: "submission-1" });
  });

  it("writes the counts-only audit inside the deleting transaction", async () => {
    const tx = { event: { findMany: vi.fn().mockResolvedValue([]) }, $queryRaw: vi.fn().mockResolvedValue([]), $executeRaw: vi.fn().mockResolvedValue(1) };
    mocks.getPrisma.mockReturnValue({ $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)) });
    const counts = await deleteExpiredMessageHistory(new Date("2027-06-15T12:00:00Z"));
    expect(counts.clubMessages).toBe(1);
    expect(mocks.writeAuditLog).toHaveBeenCalled();
    for (const call of mocks.writeAuditLog.mock.calls) expect(call[1]).toBe(tx);
  });

  it("does not say a removed payment email was sent", () => {
    const at = new Date("2026-01-01T12:00:00Z");
    expect(planEmailStatus("message-1", null, at)).toEqual({ state: "NOT_RECORDED", at: at.toISOString() });
    expect(planEmailStatus("message-1", { status: "SENT", providerDeliveryStatus: null }, at)?.state).toBe("SENT");
    expect(planEmailStatus(null, null, at)).toBeNull();
  });

  it("words the club messages page for messages that have no event", () => {
    expect(CLUB_MESSAGE_RETENTION_NOTE).not.toContain("event");
    const page = readFileSync("app/(public)/account/(portal)/clubs/[organizationId]/messages/page.tsx", "utf8");
    expect(page).not.toContain("the history is kept");
  });

  it("leaves removed rows out of the event's problem list", () => {
    expect(readFileSync("modules/operations/repository.ts", "utf8")).toContain("subjectSnapshot: { not: REMOVED_MESSAGE_SUBJECT }");
  });
});
