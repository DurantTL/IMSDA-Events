import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EventActivityPanel } from "@/components/event-activity-panel";
import { selectActivity } from "@/modules/events/settings-sections";

const entry = (id: string, action: string, summary: string) => ({ id, action, summary, actorName: "Test Staff", createdAt: "2026-12-01T15:00:00.000Z" });

/** Seed entries never show in Recent activity on Event setup. Synthetic data only. */
describe("Recent activity", () => {
  it("hides system seed entries and counts only the rest", () => {
    const html = renderToStaticMarkup(createElement(EventActivityPanel, {
      eventId: "event_1",
      kind: "general",
      showAll: false,
      selection: selectActivity([entry("a", "SEED_COMPLETED", "Created fictitious foundation preview data."), entry("b", "EVENT_UPDATED", "Changed the event dates.")], "general", false),
    }));
    expect(html).not.toContain("SEED_COMPLETED");
    expect(html).not.toContain("fictitious");
    expect(html).toContain("Changed the event dates.");
    expect(html).toContain("1 entry");
  });

  it("does not let seed entries use up slots or change the empty message", () => {
    const seeds = Array.from({ length: 12 }, (_, i) => entry(`s${i}`, "SEED_COMPLETED", "Seed."));
    const selection = selectActivity([...seeds, entry("b", "EVENT_UPDATED", "Changed the event dates.")], "general", false);
    expect(selection.entries.map((e) => e.id)).toEqual(["b"]);
    const empty = selectActivity(seeds, "general", false);
    expect(empty.entries).toEqual([]);
    expect(empty.allFilteredOut).toBe(false);
  });
});
