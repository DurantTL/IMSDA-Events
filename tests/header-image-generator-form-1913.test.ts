// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { click, flush, mount, typeInto, type Mounted } from "./helpers/dom-render";
import { HeaderImageGenerator } from "@/components/header-image-generator";

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
});

describe("header image generator inside the page editor form (#1913)", () => {
  it("makes pictures by a POST and does not submit the outer form", async () => {
    const status = { available: true, used: 0, cap: 20, remaining: 20, presets: [{ id: "natural", label: "Natural", help: "x" }] };
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return new Response(JSON.stringify({ options: [{ id: "option-1", dataUrl: "data:image/jpeg;base64,AAAA" }], usage: { used: 1, cap: 20, remaining: 19 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ status }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const submitted = vi.fn((event: Event) => event.preventDefault());
    const outer = createElement("form", { onSubmit: submitted as never }, createElement(HeaderImageGenerator, { eventId: "evt_synthetic", onChoose: () => undefined }));
    mounted = await mount(outer);
    await flush();

    await click(mounted.container.querySelector("button[aria-expanded]")!);
    expect(mounted.container.querySelectorAll("form").length).toBe(1);
    await typeInto(mounted.container.querySelector("textarea")!, "Pine forest at dawn");
    const make = Array.from(mounted.container.querySelectorAll("button")).find((b) => b.textContent === "Make pictures")!;
    expect(make.getAttribute("type")).toBe("button");
    await click(make);
    await flush();

    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body))).toMatchObject({ description: "Pine forest at dawn", preset: "natural" });
    expect(submitted).not.toHaveBeenCalled();
  });
});
