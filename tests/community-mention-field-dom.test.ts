// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MentionTextarea, writtenPicks, type MentionPick } from "@/components/community-mention-field";
import { CommunityPoll, CommunityPollFields } from "@/components/community-poll";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const onPicks = vi.fn<(picked: MentionPick[]) => void>();
const scrolled = vi.fn();

function Field() {
  const [value, setValue] = useState("");
  const [picked, setPicked] = useState<MentionPick[]>([]);
  return createElement(MentionTextarea, { endpoint: "/x", value, picked, onValueChange: setValue, onPickedChange: (next) => { onPicks(next); setPicked(next); } });
}

const box = () => host.querySelector("textarea")!;
const options = () => [...host.querySelectorAll("[role=option]")].map((option) => option.textContent);

async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), value);
    box().setSelectionRange(value.length, value.length);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  await act(async () => { box().dispatchEvent(event); });
  return event.defaultPrevented;
}

const answer = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(250); }); };

beforeEach(() => {
  vi.useFakeTimers();
  onPicks.mockClear();
  Element.prototype.scrollIntoView = scrolled;
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ people: [{ ref: "p1", name: "Ann Lee" }, { ref: "p2", name: "Bea Roe" }] }))));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("@ suggestions", () => {
  it("never picks an answer to an earlier keystroke that no longer fits", async () => {
    await act(async () => root.render(createElement(Field)));
    await type("@");
    await answer();
    expect(options()).toHaveLength(2);
    await type("@Bea");
    expect(options()).toEqual(["BRBea Roe"]);
    await type("@Zed");
    expect(options()).toEqual([]);
    expect(await press("Enter")).toBe(false);
    expect(await press("Tab")).toBe(false);
    expect(box().value).toBe("@Zed");
  });

  it("scrolls the active option into view with the arrow keys", async () => {
    await act(async () => root.render(createElement(Field)));
    await type("@");
    await answer();
    scrolled.mockClear();
    await press("ArrowDown");
    expect(scrolled.mock.contexts.at(-1)).toBe(host.querySelectorAll("[role=option]")[1]);
    await press("Enter");
    expect(onPicks).toHaveBeenLastCalledWith([{ ref: "p2", name: "Bea Roe" }]);
  });

  it("counts the longest of two picked names", () => {
    const both = [{ ref: "p1", name: "Ann" }, { ref: "p2", name: "Ann Lee" }];
    expect(writtenPicks("@Ann Lee", both)).toEqual([both[1]]);
  });
});

describe("poll focus", () => {
  it("moves to the poll after removing a vote", async () => {
    const poll = { options: [{ id: "a", text: "A", votes: 1 }], totalVotes: 1, myOptionId: "a" };
    await act(async () => root.render(createElement(CommunityPoll, { poll, question: "Q", onVote: vi.fn(), pending: false })));
    await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Remove my vote")!.click());
    expect(document.activeElement).toBe(host.querySelector("[role=group]"));
  });

  it("moves to the field before a removed option, else to Add option", async () => {
    function Options() {
      const [values, setValues] = useState(["a", "b", "c", "d"]);
      return createElement(CommunityPollFields, { options: values, onChange: setValues });
    }
    await act(async () => root.render(createElement(Options)));
    const remove = async (label: string) => act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
    await remove("Remove option 3");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Option 2");
    await remove("Remove option 1");
    expect(document.activeElement?.textContent).toContain("Add option");
  });
});
