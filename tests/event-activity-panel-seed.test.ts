import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EventActivityPanel } from "@/components/event-activity-panel";

const entry = (id: string, action: string, summary: string) => ({ id, action, summary, actorName: "Test Staff", createdAt: "2026-12-01T15:00:00.000Z" });

/** Seed entries never show in Recent activity on Event setup. Synthetic data only. */
describe("Recent activity", () => {
  it("hides system seed entries and counts only the rest", () => {
    const html = renderToStaticMarkup(createElement(EventActivityPanel, {
      eventId: "event_1",
      kind: "general",
      showAll: false,
      selection: { entries: [entry("a", "SEED_COMPLETED", "Created fictitious foundation preview data."), entry("b", "EVENT_UPDATED", "Changed the event dates.")], filtered: false, allFilteredOut: false },
    }));
    expect(html).not.toContain("SEED_COMPLETED");
    expect(html).not.toContain("fictitious");
    expect(html).toContain("Changed the event dates.");
    expect(html).toContain("1 entry");
  });
});
