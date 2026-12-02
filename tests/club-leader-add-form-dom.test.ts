// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, mount, typeInto, type Mounted } from "./helpers/dom-render";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }) }));

const { ClubLeaderAddForm } = await import("@/components/club-leader-add-form");

const clubs = [
  { id: "club_a", name: "Synthetic Pathfinders" },
  { id: "club_b", name: "Sample Adventurers" },
];

let mounted: Mounted;
beforeEach(() => refresh.mockReset());
afterEach(async () => { await mounted?.unmount(); vi.unstubAllGlobals(); });

function button(text: string) {
  return [...mounted.container.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
}

async function submitForm() {
  const form = mounted.container.querySelector("form")!;
  await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await flush();
}

async function fill(clubId: string) {
  const club = mounted.container.querySelector<HTMLSelectElement>('select[name="club"]')!;
  await act(async () => { club.value = clubId; club.dispatchEvent(new Event("change", { bubbles: true })); });
  const role = mounted.container.querySelector<HTMLSelectElement>('select[name="role"]')!;
  await act(async () => { role.value = "DEPUTY"; role.dispatchEvent(new Event("change", { bubbles: true })); });
  await typeInto(mounted.container.querySelector<HTMLInputElement>('input[name="email"]')!, "leader@example.test");
  await typeInto(mounted.container.querySelector<HTMLInputElement>('input[name="reason"]')!, "Voted by church board");
}

describe("Add a leader on the Club leaders list", () => {
  it("is a button that opens a form in place, not a link away", async () => {
    mounted = await mount(createElement(ClubLeaderAddForm, { clubs, defaultClubId: null }));
    const open = button("Add a leader");
    expect(open.getAttribute("aria-expanded")).toBe("false");
    expect(mounted.container.querySelector("form")).toBeNull();
    await click(open);
    expect(open.getAttribute("aria-expanded")).toBe("true");
    const form = mounted.container.querySelector("form")!;
    expect(form.id).toBe(open.getAttribute("aria-controls"));
    expect(mounted.container.querySelector<HTMLSelectElement>('select[name="club"]')!.value).toBe("");
    expect([...form.querySelectorAll('select[name="role"] option')].map((o) => o.textContent)).toHaveLength(4);
  });

  it("starts on the club the list is filtered to", async () => {
    mounted = await mount(createElement(ClubLeaderAddForm, { clubs, defaultClubId: "club_b" }));
    await click(button("Add a leader"));
    expect(mounted.container.querySelector<HTMLSelectElement>('select[name="club"]')!.value).toBe("club_b");
  });

  it("posts to the picked club's own route, then shows who was added and refreshes the list", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      grants: [],
      granted: { displayName: "Sam Sample", email: "leader@example.test", twoStepOn: false, emailQueued: true },
    }), { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    mounted = await mount(createElement(ClubLeaderAddForm, { clubs, defaultClubId: null }));
    await click(button("Add a leader"));
    await fill("club_a");
    await submitForm();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/admin/organizations/club_a/director-grants");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ email: "leader@example.test", role: "DEPUTY", reason: "Voted by church board" });
    expect(refresh).toHaveBeenCalled();
    expect(mounted.container.querySelector("form")).toBeNull();
    const notice = mounted.container.querySelector('[role="status"]')!;
    expect(notice.textContent).toContain("Sam Sample");
    expect(notice.textContent).toContain("is now a leader of Synthetic Pathfinders");
    expect(notice.textContent).toContain("two-step sign-in");
    expect(notice.querySelector("a")!.getAttribute("href")).toBe("/admin/organizations/club_a/directors");
  });

  it("keeps the form and shows the server's reason when the save is refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "No verified account uses that email." }), { status: 404 })));
    mounted = await mount(createElement(ClubLeaderAddForm, { clubs, defaultClubId: null }));
    await click(button("Add a leader"));
    await fill("club_b");
    await submitForm();
    expect(mounted.container.querySelector('[role="alert"]')!.textContent).toBe("No verified account uses that email.");
    expect(mounted.container.querySelector<HTMLInputElement>('input[name="email"]')!.value).toBe("leader@example.test");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("shows a field problem the server names on that field", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ issues: [{ path: ["reason"], message: "Give a short reason (at least 3 characters)." }] }), { status: 400 })));
    mounted = await mount(createElement(ClubLeaderAddForm, { clubs, defaultClubId: null }));
    await click(button("Add a leader"));
    await fill("club_a");
    await submitForm();
    expect(mounted.container.querySelector(".form-error-summary")!.textContent).toContain("Give a short reason");
    expect(mounted.container.querySelector('input[name="reason"]')!.getAttribute("aria-invalid")).toBe("true");
  });

  it("does not post without a club", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    mounted = await mount(createElement(ClubLeaderAddForm, { clubs, defaultClubId: null }));
    await click(button("Add a leader"));
    await submitForm();
    expect(fetchMock).not.toHaveBeenCalled();
    const summary = mounted.container.querySelector(".form-error-summary")!;
    expect(summary.textContent).toContain("Choose the club this leader belongs to.");
    expect(summary.textContent).toContain("Enter a valid email address.");
    expect(mounted.container.querySelector('select[name="club"]')!.getAttribute("aria-invalid")).toBe("true");
  });

  it("Cancel closes the form and returns focus to the button", async () => {
    mounted = await mount(createElement(ClubLeaderAddForm, { clubs, defaultClubId: null }));
    await click(button("Add a leader"));
    await click(button("Cancel"));
    expect(mounted.container.querySelector("form")).toBeNull();
    expect(document.activeElement).toBe(button("Add a leader"));
  });
});
