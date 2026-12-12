import { describe, expect, it } from "vitest";
import { failedEmailKind, failedEmailReason, messageTypeLabel, readProviderReport } from "@/modules/communications/failed-email-model";
import { failedEmailWheres } from "@/modules/system-admin/email-problem-filters";
import { FAILED_EMAIL_LIST_HREF } from "@/modules/system-admin/attention-model";

describe("failed email list model", () => {
  it("reads SES and Resend provider reports without keeping addresses", () => {
    expect(readProviderReport("ses.bounce.permanent", { bounceType: "Permanent", bounceSubType: "General", recipientCount: 1 }))
      .toEqual({ eventType: "ses.bounce.permanent", bounceType: "Permanent", bounceSubType: "General", providerMessage: null });
    const resend = readProviderReport("email.bounced", { type: "email.bounced", data: { to: ["a@b.test"], bounce: { type: "Permanent", subType: "NoSuchUser", message: "The recipient address does not exist." } } });
    expect(resend).toMatchObject({ bounceType: "Permanent", bounceSubType: "NoSuchUser", providerMessage: "The recipient address does not exist." });
    expect(readProviderReport("email.failed", { data: { failed: { reason: "Daily quota hit" } } }).providerMessage).toBe("Daily quota hit");
    expect(readProviderReport("x", null)).toEqual({ eventType: "x", bounceType: null, bounceSubType: null, providerMessage: null });
  });

  it("classifies and explains each problem in plain words", () => {
    expect(failedEmailKind({ status: "SENT", providerDeliveryStatus: "COMPLAINED" })).toBe("SPAM");
    expect(failedEmailKind({ status: "FAILED", providerDeliveryStatus: "BOUNCED" })).toBe("BOUNCED");
    expect(failedEmailKind({ status: "FAILED", providerDeliveryStatus: null })).toBe("FAILED");
    const bounce = failedEmailReason({
      status: "FAILED", providerDeliveryStatus: "BOUNCED", lastError: "Resend reported a permanent bounce for this recipient.", provider: "RESEND",
      report: { eventType: "email.bounced", bounceType: "Permanent", bounceSubType: "NoSuchUser", providerMessage: null },
    });
    expect(bounce).toContain("A permanent bounce: the mailbox does not exist.");
    expect(failedEmailReason({ status: "SENT", providerDeliveryStatus: "COMPLAINED", lastError: null, provider: "SES", report: null })).toContain("reported this message as spam");
    expect(failedEmailReason({ status: "FAILED", providerDeliveryStatus: null, lastError: "SMTP 550 refused", provider: null, report: null })).toBe("SMTP 550 refused");
    expect(failedEmailReason({ status: "FAILED", providerDeliveryStatus: null, lastError: null, provider: null, report: null })).toBe("The message could not be sent.");
  });

  it("labels message kinds and points the counts at the list on the Email page", () => {
    expect(messageTypeLabel("REGISTRATION_CONFIRMATION_PAID")).toBe("Registration confirmation paid");
    expect(FAILED_EMAIL_LIST_HREF).toBe("/admin/email#failed-email");
  });

  it("uses the one failed-email rule the counts use, covering account email (no event)", () => {
    const [failed, provider] = failedEmailWheres(new Date("2026-12-01T00:00:00Z"));
    expect(failed).not.toHaveProperty("eventId");
    expect(provider).not.toHaveProperty("eventId");
  });
});
