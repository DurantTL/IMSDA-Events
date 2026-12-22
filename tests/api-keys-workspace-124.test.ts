// @vitest-environment jsdom
/** #124: the API keys screen's errors and focus. Synthetic values only. */
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }) }));

import { ApiKeysWorkspace } from "@/components/api-keys-workspace";
import type { ApiKeyView } from "@/modules/external-api/repository";
import { buttonByText, click, flush, mount, submitForm, typeInto, type Mounted } from "./helpers/dom-render";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; vi.unstubAllGlobals(); });

const view: ApiKeyView = {
  id: "key_1", partnerName: "Synthetic Partner", prefix: "evk_0123456789ab", capabilities: ["events:read"],
  events: [{ id: "evt_1", name: "Synthetic Retreat" }], status: "active", createdAt: "2027-01-01T00:00:00.000Z",
  createdByName: null, expiresAt: "2027-02-01T00:00:00.000Z", lastUsedAt: null, revokedAt: null, replacedByPrefix: null,
};
const byId = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const render = async () => {
  mounted = await mount(createElement(ApiKeysWorkspace, { initialApiKeys: [view], events: [{ id: "evt_1", name: "Synthetic Retreat" }] }));
  return mounted.container;
};
const stubFetch = () => vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) =>
  Response.json(init?.method === "POST" ? { key: "evk_synthetic", apiKey: view } : { apiKeys: [view] }, { status: init?.method === "POST" ? 201 : 200 })));

describe("API keys screen", () => {
  it("marks each missing field and points it at its own message", async () => {
    const container = await render();
    await submitForm(container.querySelector("form")!);
    for (const id of ["api-key-partner", "api-key-events", "api-key-capabilities", "api-key-days"]) {
      expect(byId(id).getAttribute("aria-invalid"), id).toBe("true");
      expect(byId(id).getAttribute("aria-describedby"), id).toBe(`${id}-error`);
      expect(byId(`${id}-error`).textContent!.length).toBeGreaterThan(0);
    }
    expect(byId("api-key-days").nextElementSibling?.id).toBe("api-key-days-error");
  });

  it("moves focus to the new key, holds back another until it is saved, then returns to the list", async () => {
    stubFetch();
    const container = await render();
    await typeInto(byId("api-key-partner"), "Synthetic Partner");
    await typeInto(byId("api-key-days"), "30");
    for (const box of container.querySelectorAll('input[type="checkbox"]')) await click(box);
    await submitForm(container.querySelector("form")!);
    await flush();
    expect(document.activeElement).toBe(byId("api-key-new"));
    expect(buttonByText(container, "Create key").disabled).toBe(true);
    expect(buttonByText(container, "Rotate").disabled).toBe(true);
    await click(buttonByText(container, "I have saved it"));
    expect(document.activeElement).toBe(byId("api-key-list"));
  });

  it("shows rotate errors under their fields, and focuses the notice after a revoke", async () => {
    stubFetch();
    const container = await render();
    await click(buttonByText(container, "Rotate"));
    await click(buttonByText(container, "Rotate key"));
    expect(byId("api-key-rotate-days").getAttribute("aria-invalid")).toBe("true");
    expect(byId("api-key-rotate-days").nextElementSibling?.id).toBe("api-key-rotate-days-error");
    expect(byId("api-key-rotate-hours").getAttribute("aria-invalid")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    await click(buttonByText(container, "Cancel"));
    await click(buttonByText(container, "Revoke"));
    await click(buttonByText(container, "Revoke key"));
    await flush();
    expect(document.activeElement?.textContent).toContain("is revoked");
  });
});
