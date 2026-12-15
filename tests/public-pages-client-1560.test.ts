// @vitest-environment jsdom
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** #1560: the browser side of page counts. Synthetic paths only. */

vi.mock("next/web-vitals", () => ({ useReportWebVitals: () => undefined }));

import { PublicMetricsBeacon, PublicWebVitals, resetVitalsForTests } from "@/components/public-metrics-beacon";

const sendBeacon = vi.fn<(url: string, data: Blob) => boolean>(() => true);
const readBlob = (blob: Blob) => new Promise<string>((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsText(blob); });
const pageHits = async () => Promise.all(sendBeacon.mock.calls.filter(([url]) => url === "/api/public-metrics/page").map(async ([, blob]) => JSON.parse(await readBlob(blob as unknown as Blob))));

async function mount(path: string, extra?: { gpc?: boolean; navigation?: string; notFound?: boolean }) {
  window.history.pushState({}, "", path);
  Object.defineProperty(navigator, "globalPrivacyControl", { value: extra?.gpc, configurable: true });
  Object.defineProperty(navigator, "doNotTrack", { value: null, configurable: true });
  Object.defineProperty(document, "referrer", { value: "", configurable: true });
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: extra?.navigation ?? "navigate", responseStart: 180.4 }] as unknown as PerformanceEntryList);
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => { createRoot(host).render(createElement("div", null, createElement(PublicWebVitals), extra?.notFound ? createElement(PublicMetricsBeacon, { notFound: true }) : null)); });
}

beforeEach(() => {
  sendBeacon.mockClear();
  resetVitalsForTests();
  document.body.replaceChildren();
  Object.defineProperty(navigator, "sendBeacon", { value: sendBeacon, configurable: true });
});

describe("page count beacon", () => {
  it("sends the path only (no query) with a visit flag and the load time", async () => {
    await mount("/events/summer-camp?utm_source=news&q=jane@example.org");
    expect(await pageHits()).toEqual([{ path: "/events/summer-camp", landing: true, ttfbMs: 180 }]);
  });
  it("counts a reload as a view but not a new visit", async () => {
    await mount("/events", { navigation: "reload" });
    const [hit] = await pageHits();
    expect(hit).toEqual({ path: "/events", ttfbMs: 180 });
  });
  it("sends nothing from the staff workspace or when the visitor opted out", async () => {
    await mount("/admin/analytics");
    await mount("/events", { gpc: true });
    expect(await pageHits()).toEqual([]);
  });
  it("counts a missing page once: as not found, with no view or visit", async () => {
    await mount("/old-page", { notFound: true });
    expect(await pageHits()).toEqual([{ path: "/old-page", notFound: true }]);
  });
});
