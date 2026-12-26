import { describe, expect, it, vi } from "vitest";
import {
  isRemovedMessage,
  MESSAGE_RETENTION_NOTE,
  messageRetentionCutoffDay,
  REMOVED_MESSAGE_SUBJECT,
} from "@/modules/communications/message-retention-domain";
import { canResendConfirmationMessage } from "@/components/registration-communications-panel";

vi.mock("server-only", () => ({}));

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
});
