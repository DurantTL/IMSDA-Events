// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** #2190: the reminder design screen's messages: nothing claims to be saved or published when it is not. */
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));

import { MonthlyRecordReminderDesign } from "@/components/monthly-record-reminder-design";
import { starterReminderDesign } from "@/modules/club-reports/monthly-reminder-design-domain";
import type { BlockDocument } from "@/modules/content-blocks/schema";
import { click, mount, typeInto, type Mounted } from "./helpers/dom-render";

const starter = starterReminderDesign("early");
const published = "Published. The reminder will use this design.";
let mounted: Mounted;

async function open(stored: boolean) {
  mounted = await mount(createElement(MonthlyRecordReminderDesign, {
    canTestSend: false, ownAddress: "a@example.test", publishedLabel: null, slug: "early", stored, title: "Reminder",
    initial: { ...starter, document: starter.document as BlockDocument, updatedAt: new Date(0).toISOString() },
  }));
}
const text = () => document.body.textContent ?? "";
const buttons = (name: string) => [...document.querySelectorAll("button")].filter((button) => button.textContent === name);

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(
    url.endsWith("/preview") ? { html: "", text: "", issues: [], hasErrors: false } : {},
  ), { status: 200 })));
});
afterEach(async () => {
  await mounted?.unmount();
  vi.unstubAllGlobals();
});

describe("the reminder design screen", () => {
  it("does not say Saved before anything was saved", async () => {
    await open(false);
    expect(text()).toContain("Nothing is saved yet. This is the starting design.");
    expect(text()).not.toContain("Saved.");
  });

  it("still shows a publish error that arrives after the person typed, then clears it on the next change", async () => {
    let answer = () => {};
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/publish")) {
        await new Promise<void>((resolve) => { answer = resolve; });
        return new Response(JSON.stringify({ message: "Not published: synthetic reason." }), { status: 422 });
      }
      return new Response(JSON.stringify({ html: "", text: "", issues: [], hasErrors: false }), { status: 200 });
    }));
    await open(true);
    await click(buttons("Publish design")[0]!);
    await click([...document.querySelectorAll('[role="dialog"] button, dialog button')].find((button) => button.textContent === "Publish design")!);
    const subject = [...document.querySelectorAll("label")].find((label) => label.textContent === "Subject")!.querySelector("input")!;
    await typeInto(subject, "Typed while waiting");
    await act(async () => { answer(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(text()).toContain("Not published: synthetic reason.");
    await typeInto(subject, "Changed again");
    expect(text()).not.toContain("Not published: synthetic reason.");
  });

  it("clears a publish message once the design is edited", async () => {
    await open(true);
    await click(buttons("Publish design")[0]!);
    const confirm = [...document.querySelectorAll('[role="dialog"] button, dialog button')].find((button) => button.textContent === "Publish design")!;
    await click(confirm);
    await act(async () => { await Promise.resolve(); });
    expect(text()).toContain(published);
    const subject = [...document.querySelectorAll("label")].find((label) => label.textContent === "Subject")!.querySelector("input")!;
    await typeInto(subject, "New subject");
    expect(text()).not.toContain(published);
  });
});
