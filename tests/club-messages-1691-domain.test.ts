import { describe, expect, it } from "vitest";
import {
  CLUB_MESSAGE_BODY_MAX,
  canSendClubMessages,
  clubMessageDay,
  clubMessageEmail,
  clubMessageIdempotencyKey,
  normalizeClubMessageBody,
  summarizeDeliveryStatuses,
  didNotArrive,
} from "@/modules/club-messages/domain";
import { clubMessageAudienceSchema, clubMessageSendSchema } from "@/modules/club-messages/schemas";
import { plainTextToEmailBodyHtml } from "@/modules/communications/email-layout";
import { SEEDED_EMAIL_LAYOUT_SETTINGS } from "./fixtures/email-layout-settings";

/** The pure rules for club messages (#1691): who may send, the day of the limit, the audience and text checks, escaping. Synthetic data only. */

const good = { requestId: "request-1234", audience: { parents: true, staff: false }, subject: "Meeting moved", body: "We meet at 6 pm." };

describe("who may send", () => {
  it("is the director and deputy capability, nobody else", () => {
    expect(canSendClubMessages({ editProfile: true })).toBe(true);
    expect(canSendClubMessages({ editProfile: false })).toBe(false);
  });
});

describe("the day of the daily limit", () => {
  it("is the Central calendar date, so the evening before midnight is still the same day", () => {
    expect(clubMessageDay(new Date("2026-11-13T05:30:00.000Z"))).toBe("2026-11-12");
    expect(clubMessageDay(new Date("2026-11-13T06:30:00.000Z"))).toBe("2026-11-13");
  });

  it("follows daylight time", () => {
    expect(clubMessageDay(new Date("2026-07-15T04:30:00.000Z"))).toBe("2026-07-14");
    expect(clubMessageDay(new Date("2026-07-15T05:30:00.000Z"))).toBe("2026-07-15");
  });
});

describe("the audience", () => {
  it("needs parents or staff", () => {
    expect(clubMessageAudienceSchema.safeParse({ parents: false, staff: false }).success).toBe(false);
    expect(clubMessageAudienceSchema.safeParse({ parents: true, staff: false }).success).toBe(true);
    expect(clubMessageAudienceSchema.safeParse({ parents: false, staff: true }).success).toBe(true);
  });

  it("takes a class or staff type from the lists only and drops repeats", () => {
    const parsed = clubMessageAudienceSchema.parse({ parents: true, staff: true, classLevels: ["RANGER", "RANGER", "FRIEND"], staffTypes: ["STAFF", "STAFF"] });
    expect(parsed.classLevels).toEqual(["RANGER", "FRIEND"]);
    expect(parsed.staffTypes).toEqual(["STAFF"]);
    expect(clubMessageAudienceSchema.safeParse({ parents: true, staff: false, classLevels: ["WIZARD"] }).success).toBe(false);
    expect(clubMessageAudienceSchema.safeParse({ parents: true, staff: false, staffTypes: ["PARENT"] }).success).toBe(false);
  });

  it("keeps the units hook empty until units exist, and refuses other fields", () => {
    expect(clubMessageAudienceSchema.safeParse({ parents: true, staff: false, unitIds: [] }).success).toBe(true);
    expect(clubMessageAudienceSchema.safeParse({ parents: true, staff: false, unitIds: ["unit-1"] }).success).toBe(false);
    expect(clubMessageAudienceSchema.safeParse({ parents: true, staff: false, emails: ["a@example.test"] }).success).toBe(false);
  });
});

describe("the send request", () => {
  it("accepts a normal message and tidies the text", () => {
    const parsed = clubMessageSendSchema.parse({ ...good, subject: "  Meeting   moved ", body: "Line one  \r\n\r\n\r\n\r\nLine two" });
    expect(parsed.subject).toBe("Meeting moved");
    expect(parsed.body).toBe("Line one\n\nLine two");
  });

  it("needs a subject, a message and a client request id", () => {
    expect(clubMessageSendSchema.safeParse({ ...good, subject: "  " }).success).toBe(false);
    expect(clubMessageSendSchema.safeParse({ ...good, body: " \n " }).success).toBe(false);
    expect(clubMessageSendSchema.safeParse({ ...good, requestId: undefined }).success).toBe(false);
    expect(clubMessageSendSchema.safeParse({ ...good, requestId: "no spaces allowed here" }).success).toBe(false);
  });

  it("limits the length and refuses control characters", () => {
    expect(clubMessageSendSchema.safeParse({ ...good, body: "x".repeat(CLUB_MESSAGE_BODY_MAX + 1) }).success).toBe(false);
    expect(clubMessageSendSchema.safeParse({ ...good, body: "x".repeat(CLUB_MESSAGE_BODY_MAX) }).success).toBe(true);
    expect(clubMessageSendSchema.safeParse({ ...good, body: "hello\u0000world" }).success).toBe(false);
    expect(clubMessageSendSchema.safeParse({ ...good, subject: "a".repeat(121) }).success).toBe(false);
  });

  it("cannot carry an address list or any other field", () => {
    expect(clubMessageSendSchema.safeParse({ ...good, to: ["a@example.test"] }).success).toBe(false);
  });
});

describe("the email text", () => {
  const email = clubMessageEmail({ subject: "  Hello  there ", body: "Plain words.", clubName: "Test Pathfinders", senderName: "Pat Director", canReply: true, productName: SEEDED_EMAIL_LAYOUT_SETTINGS.productName });

  it("names the club in the subject and says who sent it and why", () => {
    expect(email.subject).toBe("Test Pathfinders: Hello there");
    expect(email.bodyText).toContain("Plain words.");
    expect(email.bodyText).toContain("Sent by Pat Director for Test Pathfinders through IMAdventist.");
    expect(email.bodyText).toContain("Reply to this email to answer the sender.");
  });

  it("does not promise a reply when there is no reply address", () => {
    const noReply = clubMessageEmail({ subject: "Hi", body: "Text", clubName: "Test Pathfinders", senderName: "", canReply: false, productName: SEEDED_EMAIL_LAYOUT_SETTINGS.productName });
    expect(noReply.bodyText).not.toContain("Reply to this email");
    expect(noReply.bodyText).toContain("your club's leader");
  });

  it("keeps markup out of the HTML the layout builds: everything is escaped text", () => {
    const hostile = clubMessageEmail({ subject: "x", body: "<script>alert(1)</script>\n\n<img src=x onerror=alert(2)> [click](https://evil.example/) **bold**", clubName: "Test Pathfinders", senderName: "Pat", canReply: false, productName: SEEDED_EMAIL_LAYOUT_SETTINGS.productName });
    const html = plainTextToEmailBodyHtml(hostile.bodyText);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/<a /i);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(2)&gt;");
  });

  it("normalises the body the same way the sent text and the stored copy do", () => {
    expect(normalizeClubMessageBody("a\r\n\r\n\r\n\r\nb  ")).toBe("a\n\nb");
  });
});

describe("the outbox key and the delivery summary", () => {
  it("is one key per message and address, case and space insensitive", () => {
    expect(clubMessageIdempotencyKey("m1", " Parent@Example.TEST ")).toBe(clubMessageIdempotencyKey("m1", "parent@example.test"));
    expect(clubMessageIdempotencyKey("m1", "a@example.test")).not.toBe(clubMessageIdempotencyKey("m2", "a@example.test"));
  });

  it("groups outbox statuses into five words", () => {
    expect(summarizeDeliveryStatuses(["SENT", "CAPTURED", "FAILED", "SUPPRESSED", "CANCELLED", "PENDING", "PROCESSING"])).toEqual({ sent: 2, failed: 1, suppressed: 1, cancelled: 1, queued: 2, bounced: 0 });
    expect(summarizeDeliveryStatuses([])).toEqual({ queued: 0, sent: 0, failed: 0, suppressed: 0, cancelled: 0, bounced: 0 });
  });
});

describe("emails that did not arrive", () => {
  it("counts a sent email the provider later bounced as bounced, not sent", () => {
    expect(summarizeDeliveryStatuses([
      { status: "SENT", providerDeliveryStatus: "DELIVERED" },
      { status: "SENT", providerDeliveryStatus: "BOUNCED" },
      { status: "SENT", providerDeliveryStatus: "COMPLAINED" },
      { status: "FAILED", providerDeliveryStatus: null },
    ])).toEqual({ sent: 2, bounced: 1, failed: 1, suppressed: 0, cancelled: 0, queued: 0 });
  });
  it("tells which states did not arrive", () => {
    expect(didNotArrive({ status: "SENT", providerDeliveryStatus: "BOUNCED" })).toBe(true);
    expect(didNotArrive({ status: "FAILED" })).toBe(true);
    expect(didNotArrive({ status: "SENT", providerDeliveryStatus: "DELIVERED" })).toBe(false);
    expect(didNotArrive("PENDING")).toBe(false);
  });
});
