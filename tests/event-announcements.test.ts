import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EventAnnouncements } from "@/components/event-announcements";

const published = { id: "a", title: "Arrival update", body: "Check-in opens at 4 PM.", priority: "NORMAL" as const, publishedAt: "2026-10-08T14:00:00.000Z" };

describe("official updates list", () => {
  it("never shows an announcement without a publish time", () => {
    const html = renderToStaticMarkup(createElement(EventAnnouncements, {
      announcements: [published, { ...published, id: "d", title: "Unfinished draft", publishedAt: null }],
    }));
    expect(html).toContain("Arrival update");
    expect(html).not.toContain("Unfinished draft");
  });

  it("says why the list is empty", () => {
    const html = renderToStaticMarkup(createElement(EventAnnouncements, { announcements: [{ ...published, publishedAt: null }] }));
    expect(html).toContain("No official updates yet");
    expect(html).not.toContain("Arrival update");
  });
});
