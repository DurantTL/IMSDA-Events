// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", async () => {
  const react = await import("react");
  const Link = react.forwardRef<HTMLAnchorElement, { href: string; children?: unknown } & Record<string, unknown>>(
    function MockLink({ href, children, ...rest }, ref) {
      return react.createElement("a", { ref, href, ...rest }, children as ReactNode);
    },
  );
  return { default: Link };
});

import { CheckInSelectedPanel, CheckInSelectedSheet, type SelectedPanelProps } from "@/components/check-in-selected-panel";
import type { CheckInArrival } from "@/modules/checkin/arrival-view";
import { click, mount, typeInto, type Mounted } from "./helpers/dom-render";

/** The selected-person panel on the check-in desk (#1577): same handlers as the row, nothing new loaded. Synthetic data only. */

const arrival: CheckInArrival = {
  id: "att-1",
  firstName: "Dana",
  lastName: "Example",
  attendeeType: "ADULT",
  checkedIn: false,
  checkedInAt: null,
  confirmationCode: "ABC123",
  balanceCents: 0,
  partySize: 2,
};

function props(overrides: Partial<SelectedPanelProps> = {}): SelectedPanelProps {
  return {
    arrival,
    held: false,
    processing: false,
    undoPending: false,
    online: true,
    canCheckIn: true,
    actionDisabled: false,
    overrideDisabled: false,
    locationName: "Main gate",
    sameRegistrationCount: 2,
    eventId: "evt-1",
    headingId: "panel-heading",
    focusHeading: false,
    onToggle: vi.fn(),
    onOverride: vi.fn(async () => ({ status: "CONFIRMED" as const, message: "ok" })),
    onNextPerson: vi.fn(),
    ...overrides,
  };
}

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });

describe("selected person panel (#1577)", () => {
  it("shows the person and one confirm button that calls the row's handler", async () => {
    const p = props();
    mounted = await mount(createElement(CheckInSelectedPanel, p));
    const root = mounted.container;
    expect(root.querySelector("h2")?.textContent).toBe("Dana Example");
    expect(root.textContent).toContain("ABC123");
    expect(root.textContent).toContain("Main gate");
    expect(root.textContent).toContain("2 people");
    expect(root.textContent).toContain("A scanned form, roster, session or meal code never checks anyone in.");
    const confirm = [...root.querySelectorAll("button")].find((b) => b.textContent === "Confirm check-in for Dana Example")!;
    expect(confirm).toBeTruthy();
    expect(confirm.disabled).toBe(false);
    await click(confirm);
    expect(p.onToggle).toHaveBeenCalledTimes(1);
  });

  it("disables the confirm button by the same rule the row uses", async () => {
    mounted = await mount(createElement(CheckInSelectedPanel, props({ actionDisabled: true })));
    const confirm = [...mounted.container.querySelectorAll("button")].find((b) => b.textContent === "Confirm check-in for Dana Example")!;
    expect(confirm.disabled).toBe(true);
  });

  it("shows the override, not a confirm button, for a held person", async () => {
    mounted = await mount(createElement(CheckInSelectedPanel, props({ held: true })));
    const text = mounted.container.textContent ?? "";
    expect(text).not.toContain("Confirm check-in for Dana Example");
    expect(text.toLowerCase()).toContain("override");
  });

  it("shows Undo, the keys link and the time for a checked-in person", async () => {
    const p = props({ arrival: { ...arrival, checkedIn: true, checkedInAt: "2026-07-01T15:05:00.000Z" }, checkedInTime: "10:05 AM" });
    mounted = await mount(createElement(CheckInSelectedPanel, p));
    const undo = [...mounted.container.querySelectorAll("button")].find((b) => b.textContent === "Undo check-in for Dana Example")!;
    expect(undo).toBeTruthy();
    await click(undo);
    expect(p.onToggle).toHaveBeenCalledTimes(1);
    expect(mounted.container.textContent).toContain("Checked in at 10:05 AM");
    expect(mounted.container.querySelector("a")?.getAttribute("href")).toBe("/check-in/assets?event=evt-1&attendee=att-1");
  });

  it("offers a retry for a saved or conflicted check-in", async () => {
    mounted = await mount(createElement(CheckInSelectedPanel, props({ savedState: "CONFLICT" })));
    expect(mounted.container.textContent).toContain("Retry check-in for Dana Example");
    expect(mounted.container.textContent).toContain("Needs review");
  });

  it("Next person calls the handler", async () => {
    const p = props();
    mounted = await mount(createElement(CheckInSelectedPanel, p));
    await click([...mounted.container.querySelectorAll("button")].find((b) => b.textContent === "Next person")!);
    expect(p.onNextPerson).toHaveBeenCalledTimes(1);
  });

  it("closes the phone sheet on Escape", async () => {
    const onClose = vi.fn();
    mounted = await mount(createElement(CheckInSelectedSheet, { headingId: "panel-heading", onClose, returnFocus: () => null }, createElement("h2", { id: "panel-heading" }, "Dana Example") as ReactNode));
    expect(mounted.container.querySelector("[role='dialog']")?.getAttribute("aria-labelledby")).toBe("panel-heading");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onClose).toHaveBeenCalled();
  });

  it("resets the override form when another person is selected (keyed by person)", async () => {
    const other: CheckInArrival = { ...arrival, id: "att-2", firstName: "Sam", lastName: "Sample" };
    const render = (a: CheckInArrival) => createElement(CheckInSelectedPanel, { ...props({ arrival: a, held: true }), key: a.id });
    mounted = await mount(render(arrival));
    await click([...mounted.container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Override")!);
    await typeInto(mounted.container.querySelector("input")!, "verified for Dana");
    expect(mounted.container.querySelector("input")?.value).toBe("verified for Dana");
    await act(async () => { mounted!.root.render(render(other)); });
    expect(mounted.container.querySelector("input")).toBeNull();
    expect(mounted.container.querySelector("h2")?.textContent).toBe("Sam Sample");
    expect(readFileSync("components/check-in-workspace.tsx", "utf8")).toContain("key={selectedArrival.id}");
  });

  it("is wired in the workspace to the row's own handlers and the live list", () => {
    const source = readFileSync("components/check-in-workspace.tsx", "utf8");
    expect(source).toContain("onToggle={() => void toggleCheckIn(selectedArrival)}");
    expect(source).toContain("onOverride={overrideFor(selectedArrival)}");
    expect(source).toContain("actionDisabled={actionDisabledFor(selectedArrival, selectedProcessing)}");
    expect(source).toContain("arrivals.find((arrival) => arrival.id === selectedId)");
    expect(source).toContain("aria-pressed={selectedId === arrival.id}");
  });
});
