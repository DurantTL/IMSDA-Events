// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { OTHER_ADULT, SupportCopyPicker } from "@/components/support-copy-picker";
import { mount, type Mounted } from "./helpers/dom-render";

let view: Mounted | null = null;
afterEach(async () => { await view?.unmount(); view = null; });

const picker = (error: string) => createElement(SupportCopyPicker, { id: "r1", stored: null, onChange: () => {}, value: { choice: OTHER_ADULT, other: "x", error } });

describe("the adult chooser after a failed send", () => {
  it("opens and focuses the field every time, also after being closed again", async () => {
    view = await mount(picker("Enter an adult."));
    const panel = view.container.querySelector("details")!;
    const field = view.container.querySelector("input")!;
    expect(panel.open).toBe(true);
    expect(document.activeElement).toBe(field);
    panel.open = false;
    field.blur();
    view.root.render(picker("Enter an adult."));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(panel.open).toBe(true);
    expect(document.activeElement).toBe(field);
  });
});
