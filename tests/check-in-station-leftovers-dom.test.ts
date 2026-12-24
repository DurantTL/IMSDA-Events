// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ resolveStation: vi.fn(), gate: vi.fn(async () => false) }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/modules/checkin-stations/repository", () => ({ resolveStation: mocks.resolveStation }));
vi.mock("@/modules/checkin-stations/gate-service", () => ({ isGateModeEnabled: mocks.gate }));

import CheckInStationPage from "@/app/check-in-station/page";
import { stationQueueStorageKey } from "@/modules/checkin-stations/offline-queue";
import { buttonByText, click, flush, mount, type Mounted } from "./helpers/dom-render";

/** Another station's unsent names on the station screen and on the "not active" page. Synthetic data only. */

let mounted: Mounted;
const oldKey = stationQueueStorageKey("st-old");
const list = (name: string) => JSON.stringify([{ queuedAt: new Date().toISOString(), items: [{ attendeeId: name, name }] }]);
const text = () => mounted.container.textContent ?? "";

async function openPage() {
  mounted = await mount(await CheckInStationPage());
  await flush(5);
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.localStorage.setItem(oldKey, list("Avery Test"));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
});
afterEach(async () => {
  await mounted?.unmount();
  vi.unstubAllGlobals();
});

describe("the page with no active station", () => {
  it("shows how many are waiting, not who, and removes nothing", async () => {
    mocks.resolveStation.mockResolvedValue(null);
    await openPage();
    expect(text()).toContain("1 person was not checked in. To see their names, start a station");
    expect(text()).not.toContain("Avery Test");
    expect([...mounted.container.querySelectorAll("button")]).toEqual([]);
    expect(window.localStorage.getItem(oldKey)).not.toBeNull();
  });
});

describe("the station screen", () => {
  beforeEach(() => {
    mocks.resolveStation.mockResolvedValue({ station: { id: "st-new", eventId: "e1", label: "Door" }, eventName: "Synthetic Event", capabilities: { canRecordPayments: false } });
  });

  it("shows the names until staff confirm the dismissal", async () => {
    await openPage();
    expect(text()).toContain("Avery Test");
    await click(buttonByText(mounted.container, "Dismiss"));
    await click(buttonByText(mounted.container, "Keep names"));
    expect(window.localStorage.getItem(oldKey)).not.toBeNull();
    await click(buttonByText(mounted.container, "Dismiss"));
    await click(buttonByText(mounted.container, "Dismiss names"));
    expect(window.localStorage.getItem(oldKey)).toBeNull();
    expect(text()).not.toContain("Avery Test");
    await flush(3);
    expect(document.activeElement?.id).toBe("cis-code");
  });

  it("keeps a list that changed after it was shown, and shows it again", async () => {
    await openPage();
    await click(buttonByText(mounted.container, "Dismiss"));
    window.localStorage.setItem(oldKey, list("Blake Test"));
    await click(buttonByText(mounted.container, "Dismiss names"));
    expect(window.localStorage.getItem(oldKey)).not.toBeNull();
    expect(text()).toContain("Blake Test");
  });

  it("moves focus to the page heading after a dismissal in gate mode", async () => {
    mocks.gate.mockResolvedValueOnce(true);
    await openPage();
    await click(buttonByText(mounted.container, "Gate"));
    await click(buttonByText(mounted.container, "Dismiss"));
    await click(buttonByText(mounted.container, "Dismiss names"));
    await flush(3);
    expect(document.activeElement).toBe(mounted.container.querySelector("header h1"));
  });
});
