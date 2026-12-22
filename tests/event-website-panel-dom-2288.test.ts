// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventWebsitePanel } from "@/components/event-website-panel";
import { mount, type Mounted } from "./helpers/dom-render";

/** The staff event website panel (#2288). Synthetic data only. */
const sections = [
  { kind: "RICH_TEXT" as const, title: "Schedule", body: "Text", isPublished: true },
  { kind: "RICH_TEXT" as const, title: "Draft notes", body: "Text", isPublished: false },
];
let mounted: Mounted;
afterEach(async () => { await mounted?.unmount(); });

const panel = (props: Record<string, unknown> = {}) => createElement(EventWebsitePanel, {
  eventId: "event-1", initial: { isEnabled: false, menu: [] }, everSaved: false, sections, hasPublishedLook: true, onDirtyChange: vi.fn(), ...props,
});
const saveButton = () => mounted.container.querySelector<HTMLButtonElement>('button[type="submit"]')!;

describe("event website panel (#2288)", () => {
  it("allows the first save with nothing changed, and not a second one", async () => {
    mounted = await mount(panel());
    expect(saveButton().disabled).toBe(false);
    await mounted.unmount();
    mounted = await mount(panel({ everSaved: true }));
    expect(saveButton().disabled).toBe(true);
  });

  it("says which section items will not appear", async () => {
    mounted = await mount(panel({ everSaved: true, initial: { isEnabled: true, menu: [
      { label: "Plan", type: "SECTION", value: "Schedule" },
      { label: "Notes", type: "SECTION", value: "Draft notes" },
      { label: "Old", type: "SECTION", value: "Renamed" },
    ] } }));
    const rows = [...mounted.container.querySelectorAll("li")].map((row) => row.textContent);
    expect(rows[0]).not.toContain("appear");
    expect(rows[1]).toContain("until the section is published");
    expect(rows[2]).toContain("Choose another section or remove the item.");
  });

  it("focuses a linked error summary and points each field at its message", async () => {
    mounted = await mount(panel({ everSaved: false, initial: { isEnabled: true, menu: [{ label: "", type: "URL", value: "nope" }] } }));
    await act(async () => { saveButton().click(); });
    const summary = mounted.container.querySelector<HTMLElement>(".form-error-summary")!;
    expect(document.activeElement).toBe(summary);
    const links = [...summary.querySelectorAll("a")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["#website-menu-0-label", "#website-menu-0-value"]);
    for (const link of links) {
      const field = mounted.container.querySelector(link.getAttribute("href")!)!;
      expect(field.getAttribute("aria-invalid")).toBe("true");
      const message = mounted.container.querySelector(`#${field.getAttribute("aria-describedby")}`);
      expect(message?.textContent).toBeTruthy();
    }
  });
});
