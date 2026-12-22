// @vitest-environment jsdom
import { createElement } from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buttonByText, click, mount, submitForm, typeInto, type Mounted } from "./helpers/dom-render";

/** Online sessions (#86) in the browser: the attendee card refreshes itself, and the staff form never drops work silently. */

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: () => {}, replace: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { OnlineSessionsCard } from "@/components/online-sessions-card";
import { OnlineSessionsWorkspace } from "@/components/online-sessions-workspace";
import type { AttendeeOnlineView } from "@/modules/online-sessions/attendee-view";
import type { StaffOnlineSetup, StaffSessionView } from "@/modules/online-sessions/repository";

let mounted: Mounted | null = null;
const fetchMock = vi.fn();

beforeEach(() => {
  refresh.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const view: AttendeeOnlineView = {
  formatLabel: "Online only",
  fallbackInstructions: null,
  readAt: "2027-03-02T15:00:00.000Z",
  sessions: [{
    id: "s1", title: "Synthetic session", description: null, whenLabel: "Later", recording: null,
    join: { state: "OPENS", label: "Opens at 11:00 AM CST" },
    changesAt: ["2027-03-02T17:00:00.000Z", "2027-03-02T18:00:00.000Z", "2027-03-02T18:30:00.000Z"],
  }],
};

describe("attendee card", () => {
  it("reads the page again at the next opening time, by the server's clock", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // The device clock is a day wrong; the wait is still measured from what the server read.
    vi.setSystemTime(new Date("2027-03-03T15:00:00Z"));
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    mounted = await mount(createElement(OnlineSessionsCard, { view, endpointBase: "/x" }));
    await act(async () => { vi.advanceTimersByTime(2 * 3_600_000 + 3000); });
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("reads the page again when the tab becomes visible, and stops listening when it closes", async () => {
    mounted = await mount(createElement(OnlineSessionsCard, { view, endpointBase: "/x" }));
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(refresh).toHaveBeenCalledTimes(1);
    await mounted.unmount();
    mounted = null;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

const session = (id: string, title: string): StaffSessionView => ({
  id, title, description: null, whenLabel: "Later", phase: "UPCOMING", startsLocal: "2027-03-02T18:00", endsLocal: "2027-03-02T19:00",
  opensMinutesBefore: 30, closesMinutesAfter: 30, links: { join: "meet.example.test", host: "meet.example.test", recording: "video.example.test" },
  recordingAvailableUntil: "2027-03-10", recordingUntilLabel: "March 10, 2027",
});
const setup: StaffOnlineSetup = {
  format: "HYBRID", fallbackInstructions: null, timezone: "America/Chicago", youth: false,
  sessions: [session("s1", "First synthetic"), session("s2", "Second synthetic")],
};
const workspace = () => mount(createElement(OnlineSessionsWorkspace, { eventId: "event-1", initial: setup }));
const card = (title: string) => [...mounted!.container.querySelectorAll("li")].find((item) => item.querySelector("h3")?.textContent === title)!;
const titleInput = () => card("First synthetic").querySelector<HTMLInputElement>("#online-s1-title")!;
const dialog = () => document.querySelector("dialog[open], [role=dialog], [role=alertdialog]");

describe("staff page", () => {
  it("shows the recording's last day in words", async () => {
    mounted = await workspace();
    expect(mounted.container.textContent).toContain("Recording available through March 10, 2027.");
    expect(mounted.container.textContent).not.toContain("2027-03-10");
  });

  it.each([["join", "join link"], ["host", "host link"], ["recording", "recording link"]])("asks for the new %s link when Replace is left blank", async (kind, name) => {
    mounted = await workspace();
    await click(buttonByText(card("First synthetic"), "Edit session"));
    await click(buttonByText(card("First synthetic"), `Replace ${name}`));
    await submitForm(card("First synthetic").querySelector("form")!);
    expect(card("First synthetic").textContent).toContain(`Enter the new ${name}, or choose Keep saved ${name}.`);
    expect(card("First synthetic").querySelector(`#online-s1-${kind}`)?.getAttribute("aria-invalid")).toBe("true");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a web address in the title and says so under title and description", async () => {
    mounted = await workspace();
    expect(mounted.container.textContent).toContain("No meeting links here. Titles show on the public event page.");
    expect(mounted.container.textContent).toContain("No meeting links here. Use the link fields below.");
    await click(buttonByText(card("First synthetic"), "Edit session"));
    await typeInto(titleInput(), "Join at HTTPS://meet.example.test/x");
    await submitForm(card("First synthetic").querySelector("form")!);
    expect(card("First synthetic").textContent).toContain("Don't put a web address in the title.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks before Cancel or another Edit drops unsaved changes, and not otherwise", async () => {
    mounted = await workspace();
    await click(buttonByText(card("First synthetic"), "Edit session"));
    await click(buttonByText(card("Second synthetic"), "Edit session"));
    expect(dialog()).toBeNull();
    await click(buttonByText(card("First synthetic"), "Edit session"));
    await typeInto(titleInput(), "Changed");
    await click(buttonByText(card("Second synthetic"), "Edit session"));
    expect(dialog()?.textContent).toContain("Discard your changes");
    await click(buttonByText(dialog() as HTMLElement, "Keep editing"));
    expect(titleInput().value).toBe("Changed");
    await click(buttonByText(card("First synthetic"), "Cancel"));
    await click(buttonByText(dialog() as HTMLElement, "Discard changes"));
    expect(mounted.container.querySelector("#online-s1-title")).toBeNull();
  });

  it("confirms an added session beside the Add button", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => setup });
    mounted = await workspace();
    const form = mounted.container.querySelector<HTMLFormElement>("section[aria-labelledby=online-add] form")!;
    await typeInto(form.querySelector<HTMLInputElement>("#online-new-title")!, "Third synthetic");
    await typeInto(form.querySelector<HTMLInputElement>("#online-new-startsAt")!, "2027-03-02T20:00");
    await typeInto(form.querySelector<HTMLInputElement>("#online-new-endsAt")!, "2027-03-02T21:00");
    await submitForm(form);
    expect(form.textContent).toContain("Saved. The session was added.");
    expect(mounted.container.textContent?.match(/The session was added/g)).toHaveLength(1);
  });
});
