// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: nav.push, refresh: nav.refresh, replace: vi.fn() }) }));

import { ClubQuizEditor } from "@/components/club-quiz-editor";
import { ClubQuizPracticeRun } from "@/components/club-quiz-practice";
import type { ClubQuizEdit, ClubQuizPractice } from "@/modules/club-quizzes/repository";
import { buttonByText, click, flush, mount, submitForm, typeInto, type Mounted } from "./helpers/dom-render";

/** The quiz editor and the practice run in a real DOM, with the network mocked (#1702). Synthetic data only. */

const V1 = "2026-11-12T12:00:00.000Z";
const V2 = "2026-11-12T12:05:00.000Z";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fetchMock = vi.fn();
let mounted: Mounted;

const editable: ClubQuizEdit = {
  id: "quiz-1",
  version: V1,
  title: "Synthetic quiz",
  timeLimitMinutes: null,
  questions: [
    { prompt: "Synthetic question one?", choices: ["A", "B", "C"], correctIndex: 1 },
    { prompt: "Synthetic question two?", choices: ["D", "E"], correctIndex: 0 },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => {
  await mounted?.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const $ = (selector: string) => mounted.container.querySelector<HTMLElement>(selector)!;
const form = () => mounted.container.querySelector("form")!;
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const promptIds = () => [...mounted.container.querySelectorAll("textarea")].map((area) => area.id);
const beforeUnload = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

describe("the quiz editor", () => {
  it("keeps the unsaved-changes guard after a save of an existing quiz, and only leaves on its own for a new one", async () => {
    mounted = await mount(createElement(ClubQuizEditor, { organizationId: "club-1", quiz: editable }));
    fetchMock.mockResolvedValue(json({ updated: true, version: V2 }));
    await typeInto(input("quiz-title"), "Renamed");
    expect(beforeUnload()).toBe(true);
    await submitForm(form());
    await flush();
    expect(nav.push).not.toHaveBeenCalled();
    expect(beforeUnload()).toBe(false);
    await typeInto(input("quiz-title"), "Renamed again");
    expect(beforeUnload()).toBe(true);
    // The next save carries the version the last save returned.
    await submitForm(form());
    await flush();
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body).version).toBe(V2);
    await mounted.unmount();

    fetchMock.mockResolvedValue(json({ quiz: { id: "quiz-9" } }, 201));
    mounted = await mount(createElement(ClubQuizEditor, { organizationId: "club-1", quiz: null }));
    await typeInto(input("quiz-title"), "New");
    await typeInto($("textarea") as HTMLTextAreaElement, "Synthetic question?");
    const choices = [...mounted.container.querySelectorAll<HTMLInputElement>("input[type=text], input:not([type])")].filter((entry) => entry.id.includes("-choice-"));
    await typeInto(choices[0]!, "A");
    await typeInto(choices[1]!, "B");
    await click(mounted.container.querySelectorAll<HTMLInputElement>("input[type=radio]")[0]!);
    for (const position of [4, 3]) await click(buttonByText(mounted.container, `Remove choice ${position} of question 1`));
    await submitForm(form());
    await flush();
    expect(nav.push).toHaveBeenCalledWith("/account/clubs/club-1/quizzes");
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).not.toHaveProperty("version");
  });

  it("puts focus back after a save, a stale save and a failed save, on the button or the field Enter was pressed in", async () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { callback(0); return 0; });
    mounted = await mount(createElement(ClubQuizEditor, { organizationId: "club-1", quiz: editable }));
    const save = () => document.getElementById("quiz-save") as HTMLButtonElement;
    for (const response of [json({ updated: true, version: V2 }), json({ message: "Someone else changed this quiz." }, 409)]) {
      fetchMock.mockResolvedValue(response);
      save().focus();
      await submitForm(form());
      await flush();
      expect(document.activeElement).toBe(save());
    }
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    input("quiz-title").focus();
    await submitForm(form());
    await flush();
    expect(document.activeElement).toBe(input("quiz-title"));
    vi.restoreAllMocks();
  });

  it("locks every field while a save is in flight", async () => {
    mounted = await mount(createElement(ClubQuizEditor, { organizationId: "club-1", quiz: editable }));
    let release: (value: Response) => void = () => {};
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => { release = resolve; }));
    await submitForm(form());
    expect(($(".lock, fieldset") as HTMLFieldSetElement).disabled).toBe(true);
    expect(input("quiz-title").matches(":disabled")).toBe(true);
    await act(async () => { release(json({ updated: true, version: V2 })); });
    await flush();
    expect(input("quiz-title").matches(":disabled")).toBe(false);
  });

  it("sends the loaded version, and on a stale save says so and keeps the draft", async () => {
    mounted = await mount(createElement(ClubQuizEditor, { organizationId: "club-1", quiz: editable }));
    fetchMock.mockResolvedValue(json({ error: "CONFLICT", message: "Someone else changed this quiz. Reload the page." }, 409));
    await typeInto(input("quiz-title"), "My change");
    await submitForm(form());
    await flush();
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).version).toBe(V1);
    expect(mounted.container.textContent).toContain("Not saved: Someone else changed this quiz.");
    expect(input("quiz-title").value).toBe("My change");
    expect(nav.push).not.toHaveBeenCalled();
    expect(beforeUnload()).toBe(true);
  });

  it("says it plainly when the server can't be reached", async () => {
    mounted = await mount(createElement(ClubQuizEditor, { organizationId: "club-1", quiz: editable }));
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await submitForm(form());
    await flush();
    expect(mounted.container.textContent).toContain("Not saved: Couldn't reach the server. Check your connection and try again.");
    expect(mounted.container.textContent).not.toContain("Failed to fetch");
  });

  it("labels the question box 'Question text'", async () => {
    mounted = await mount(createElement(ClubQuizEditor, { organizationId: "club-1", quiz: editable }));
    expect(mounted.container.querySelector(`label[for="${promptIds()[0]}"]`)!.textContent).toContain("Question text");
  });

  it("asks before removing a question that has content, and moves focus to the next question", async () => {
    mounted = await mount(createElement(ClubQuizEditor, { organizationId: "club-1", quiz: editable }));
    const ids = promptIds();
    await click(buttonByText(mounted.container, "Remove question 1"));
    expect(document.body.textContent).toContain("Remove question 1?");
    expect(promptIds()).toHaveLength(2);
    await click(buttonByText(document.body, "Cancel"));
    expect(promptIds()).toHaveLength(2);
    await click(buttonByText(mounted.container, "Remove question 1"));
    await click(buttonByText(document.body, "Remove question"));
    expect(promptIds()).toEqual([ids[1]]);
    expect(document.activeElement?.id).toBe(ids[1]);
  });

  it("removes an empty question at once and focuses the neighbour", async () => {
    mounted = await mount(createElement(ClubQuizEditor, { organizationId: "club-1", quiz: editable }));
    await click(buttonByText(mounted.container, "Add a question"));
    const ids = promptIds();
    expect(ids).toHaveLength(3);
    expect(document.activeElement?.id).toBe(ids[2]);
    await click(buttonByText(mounted.container, "Remove question 3"));
    expect(document.body.textContent).not.toContain("Remove question 3?");
    expect(promptIds()).toEqual(ids.slice(0, 2));
    expect(document.activeElement?.id).toBe(ids[1]);
  });

  it("clears the error messages when a choice is removed, and keeps focus on a choice", async () => {
    mounted = await mount(createElement(ClubQuizEditor, { organizationId: "club-1", quiz: editable }));
    await typeInto(input("quiz-title"), "");
    await submitForm(form());
    expect(mounted.container.textContent).toContain("1 thing to fix before saving");
    expect(mounted.container.textContent).toContain("Enter a title.");
    await click(buttonByText(mounted.container, "Remove choice 3 of question 1"));
    expect(mounted.container.textContent).not.toContain("thing to fix");
    expect(mounted.container.textContent).not.toContain("Enter a title.");
    expect(document.activeElement?.id).toMatch(/-choice-/);
    expect(document.activeElement?.tagName).toBe("INPUT");
  });
});

const practiceQuiz: ClubQuizPractice = {
  id: "quiz-1",
  version: V1,
  title: "Synthetic quiz",
  timeLimitMinutes: 2,
  questions: [{ prompt: "Synthetic question one?", choices: ["A", "B", "C"] }, { prompt: "Synthetic question two?", choices: ["D", "E"] }],
};
const scored = { result: { correct: 1, total: 2, percent: 50, results: [{ chosenIndex: 1, correctIndex: 1, correct: true }, { chosenIndex: null, correctIndex: 0, correct: false }] } };
const run = (quiz: ClubQuizPractice = practiceQuiz) => createElement(ClubQuizPracticeRun, { organizationId: "club-1", quiz });
const answerFirst = async () => click(mounted.container.querySelectorAll<HTMLInputElement>("input[type=radio]")[1]!);
const tick = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

describe("a practice run", () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it("moves focus to the questions when it starts, and shows a timer", async () => {
    mounted = await mount(run());
    await click(buttonByText(mounted.container, "Start practice"));
    expect(document.activeElement?.textContent).toBe("Answer each question");
    expect($("[role=timer]").textContent).toBe("Time left: 2:00");
    await tick(5000);
    expect($("[role=timer]").textContent).toBe("Time left: 1:55");
  });

  it("sends the answers with the quiz's version and shows the server's score", async () => {
    mounted = await mount(run({ ...practiceQuiz, timeLimitMinutes: null }));
    fetchMock.mockResolvedValue(json(scored));
    await click(buttonByText(mounted.container, "Start practice"));
    await answerFirst();
    await submitForm(form());
    // One question is blank, so it asks first.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("1 question is blank and will count as not right.");
    await click(buttonByText(document.querySelector<HTMLElement>("[role=dialog]")!, "Finish and score"));
    await flush();
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ answers: [1, null], version: V1 });
    expect(mounted.container.textContent).toContain("You got 1 of 2 right (50%)");
    expect(document.activeElement?.textContent).toContain("You got 1 of 2 right");
  });

  it("does not ask when nothing is blank", async () => {
    mounted = await mount(run({ ...practiceQuiz, timeLimitMinutes: null }));
    fetchMock.mockResolvedValue(json(scored));
    await click(buttonByText(mounted.container, "Start practice"));
    for (const radio of [...mounted.container.querySelectorAll<HTMLInputElement>("input[type=radio]")].filter((entry) => entry.value === "0")) await click(radio);
    await submitForm(form());
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says the quiz changed, and keeps the answers, when the version no longer matches", async () => {
    mounted = await mount(run({ ...practiceQuiz, timeLimitMinutes: null }));
    fetchMock.mockResolvedValue(json({ error: "CONFLICT", message: "This quiz changed. Reload the page and start again." }, 409));
    await click(buttonByText(mounted.container, "Start practice"));
    for (const radio of [...mounted.container.querySelectorAll<HTMLInputElement>("input[type=radio]")].filter((entry) => entry.value === "0")) await click(radio);
    await submitForm(form());
    await flush();
    expect(mounted.container.textContent).toContain("This quiz changed. Reload the page and start again.");
    expect(mounted.container.querySelectorAll<HTMLInputElement>("input[type=radio]:checked")).toHaveLength(2);
  });

  it("sends once when time is up, locks the answers when that fails, and retries only by hand", async () => {
    mounted = await mount(run());
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await click(buttonByText(mounted.container, "Start practice"));
    await answerFirst();
    await tick(120_000);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await tick(30_000);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mounted.container.textContent).toContain("Couldn't reach the server");
    expect(mounted.container.textContent).toContain("Your answers are still here.");
    expect(mounted.container.querySelector<HTMLInputElement>("input[type=radio]")!.matches(":disabled")).toBe(true);
    expect(mounted.container.querySelectorAll<HTMLInputElement>("input[type=radio]:checked")).toHaveLength(1);
    fetchMock.mockResolvedValue(json(scored));
    await click(buttonByText(mounted.container, "Try scoring again"));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body).answers).toEqual([1, null]);
    expect(mounted.container.textContent).toContain("You got 1 of 2 right");
  });

  it("announces the last minute once", async () => {
    mounted = await mount(run());
    await click(buttonByText(mounted.container, "Start practice"));
    expect($("[role=status]").textContent).toBe("");
    await tick(61_000);
    expect($("[role=status]").textContent).toBe("1 minute left.");
    await tick(10_000);
    expect($("[role=status]").textContent).toBe("1 minute left.");
  });

  it("puts focus back on the button after a failed send, and after time runs out", async () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { callback(0); return 0; });
    mounted = await mount(run());
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await click(buttonByText(mounted.container, "Start practice"));
    for (const radio of [...mounted.container.querySelectorAll<HTMLInputElement>("input[type=radio]")].filter((entry) => entry.value === "0")) await click(radio);
    document.getElementById("quiz-finish")!.focus();
    await submitForm(form());
    await flush();
    expect(document.activeElement?.id).toBe("quiz-finish");
    await tick(120_000);
    await flush();
    expect(document.activeElement?.id).toBe("quiz-finish");
    expect(mounted.container.querySelector("[role=status]")!.textContent).toBe("");
    vi.restoreAllMocks();
  });

  it("closes the blank-answers question when a new run starts or time runs out", async () => {
    mounted = await mount(run());
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await click(buttonByText(mounted.container, "Start practice"));
    await submitForm(form());
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    await tick(120_000);
    await flush();
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("offers a reload, not a retry, when the quiz changed", async () => {
    mounted = await mount(run({ ...practiceQuiz, timeLimitMinutes: null }));
    fetchMock.mockResolvedValue(json({ message: "This quiz changed. Reload the page and start again." }, 409));
    await click(buttonByText(mounted.container, "Start practice"));
    for (const radio of [...mounted.container.querySelectorAll<HTMLInputElement>("input[type=radio]")].filter((entry) => entry.value === "0")) await click(radio);
    await submitForm(form());
    await flush();
    expect(mounted.container.textContent).toContain("Not saved: This quiz changed. Reload the page and start again.");
    expect(mounted.container.textContent).not.toContain("Your answers are still here");
    expect(buttonByText(mounted.container, "Reload the page")).toBeTruthy();
    expect(mounted.container.textContent).not.toContain("Try scoring again");
  });

  it("does not send a second copy when time runs out during a send", async () => {
    mounted = await mount(run());
    let release: (value: Response) => void = () => {};
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => { release = resolve; }));
    await click(buttonByText(mounted.container, "Start practice"));
    for (const radio of [...mounted.container.querySelectorAll<HTMLInputElement>("input[type=radio]")].filter((entry) => entry.value === "0")) await click(radio);
    await submitForm(form());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await tick(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => { release(json(scored)); });
    await flush();
    expect(mounted.container.textContent).toContain("You got 1 of 2 right");
  });

  it("keeps the timer in a sticky box", async () => {
    mounted = await mount(run());
    await click(buttonByText(mounted.container, "Start practice"));
    expect($("[role=timer]").className).toMatch(/timer/);
  });
});
