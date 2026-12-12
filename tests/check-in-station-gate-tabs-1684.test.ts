// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }) }));
import { CheckInStationScreen } from "@/components/check-in-station";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** #1684: the Check-in | Gate switch is the shared tabs component, and an open station learns that gate mode was switched on. Synthetic data only. */
let root: Root | null = null;
let gateEnabled = false;

function mount(gateModeEnabled: boolean) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(createElement(CheckInStationScreen, { stationId: "station_1", eventId: "event_1", eventName: "Synthetic Camporee", stationLabel: "Front gate", canRecordPayments: false, gateModeEnabled }));
  });
}
const tabs = () => [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}

beforeEach(() => {
  gateEnabled = false;
  window.localStorage.clear();
  vi.stubGlobal("fetch", vi.fn((path: string) => Promise.resolve(new Response(JSON.stringify(path.endsWith("/gate-status") ? { enabled: gateEnabled } : {}), { status: 200 }))));
});
afterEach(() => {
  act(() => { root?.unmount(); });
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("station modes (#1684)", () => {
  it("shows no tabs while gate mode is off", () => {
    mount(false);
    expect(tabs()).toHaveLength(0);
  });

  it("uses the shared tabs: a tablist named Station mode, Check-in selected, Gate one click away", async () => {
    mount(true);
    expect(document.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe("Station mode");
    expect(tabs().map((tab) => [tab.textContent, tab.getAttribute("aria-selected")])).toEqual([["Check-in", "true"], ["Gate", "false"]]);
    await act(async () => { tabs()[1]!.click(); });
    expect(tabs().map((tab) => tab.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    expect(document.getElementById("cis-gate-entry")).not.toBeNull();
    const panel = document.querySelector('[role="tabpanel"]')!;
    expect(panel.getAttribute("aria-labelledby")).toBe(tabs()[1]!.id);
  });

  it("shows the Gate tab on an open station once gate mode is switched on, without a reload", async () => {
    mount(false);
    expect(tabs()).toHaveLength(0);
    gateEnabled = true;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect(tabs().map((tab) => tab.textContent)).toEqual(["Check-in", "Gate"]);
  });

  it("drops the Gate tab and goes back to check-in when it is switched off", async () => {
    gateEnabled = true;
    mount(true);
    await act(async () => { tabs()[1]!.click(); });
    expect(document.getElementById("cis-gate-entry")).not.toBeNull();
    gateEnabled = false;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect(tabs()).toHaveLength(0);
    expect(document.getElementById("cis-gate-entry")).toBeNull();
  });

  it("opens on Check-in, not Gate, when gate mode is switched off and on again", async () => {
    gateEnabled = true;
    mount(true);
    await act(async () => { tabs()[1]!.click(); });
    gateEnabled = false;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    gateEnabled = true;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect(tabs().map((tab) => [tab.textContent, tab.getAttribute("aria-selected")])).toEqual([["Check-in", "true"], ["Gate", "false"]]);
    expect(document.getElementById("cis-gate-entry")).toBeNull();
  });

  it("does not take focus back from the tab when returning to Check-in, but does on first load", async () => {
    mount(true);
    expect(document.activeElement?.id).toBe("cis-code");
    await act(async () => { tabs()[1]!.click(); });
    await act(async () => { tabs()[0]!.click(); });
    expect(document.activeElement?.id).not.toBe("cis-code");
  });

  it("stops polling once stopped: a 401 from the status check stops the station and no more polls follow", async () => {
    vi.useFakeTimers();
    const calls = () => (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([path]) => String(path).endsWith("/gate-status")).length;
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({ error: "STATION_INACTIVE", message: "This station has stopped." }), { status: 401 }))));
    mount(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(calls()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
    expect(calls()).toBe(1);
  });

  it("also asks every minute", async () => {
    vi.useFakeTimers();
    mount(false);
    gateEnabled = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(tabs().map((tab) => tab.textContent)).toEqual(["Check-in", "Gate"]);
  });
});
