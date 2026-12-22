import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FailedEmailList } from "@/components/failed-email-list";
import { SuppressedAddressesPanel } from "@/components/suppressed-addresses-panel";
import type { FailedEmailRow } from "@/modules/communications/failed-email-model";
import { sesSuppressionListUrl } from "@/modules/communications/suppression-labels";

const url = "https://console.aws.amazon.com/ses/home?region=us-east-2#/suppression-list";

const row: FailedEmailRow = {
  id: "m1", recipientEmail: "person@example.test", recipientName: null, subject: "Hello", messageType: "Club invite",
  kind: "SPAM", statusLabel: "Marked as spam", reason: "Reported.", at: "2026-12-21T16:11:00.000Z", eventId: null,
  eventName: null, clubName: null, provider: "SES", suppression: "COMPLAINT", deliveryLogHref: null,
};

function list(overrides: Partial<FailedEmailRow>, sesBlockListUrl: string | null = url) {
  return renderToStaticMarkup(createElement(FailedEmailList, {
    list: { windowDays: 7, total: 1, generatedAt: row.at, rows: [{ ...row, ...overrides }] }, sesBlockListUrl,
  }));
}

describe("Amazon SES block list link", () => {
  it("builds the console page for the sending region only", () => {
    expect(sesSuppressionListUrl(" us-east-2 ")).toBe(url);
    expect(sesSuppressionListUrl(undefined)).toBeNull();
    expect(sesSuppressionListUrl("")).toBeNull();
    expect(sesSuppressionListUrl("us-east-2&x=1")).toBeNull();
  });

  it("shows beside a blocked SES row, and nowhere else", () => {
    expect(list({})).toContain("Open Amazon&#x27;s block list");
    expect(list({ suppression: null })).not.toContain("Amazon&#x27;s block list");
    expect(list({ provider: "RESEND" })).not.toContain("Amazon&#x27;s block list");
    expect(list({}, null)).not.toContain("Amazon&#x27;s block list");
  });

  it("explains the steps on the Not sending list when SES is set up", () => {
    const empty = { total: 0, rows: [] };
    const html = renderToStaticMarkup(createElement(SuppressedAddressesPanel, { initial: empty, sesBlockListUrl: url }));
    expect(html).toContain("First remove the address there");
    expect(html).toContain('target="_blank"');
    expect(renderToStaticMarkup(createElement(SuppressedAddressesPanel, { initial: empty }))).not.toContain("Amazon");
  });
});
