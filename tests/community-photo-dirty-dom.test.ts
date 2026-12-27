// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: nav.refresh, push: vi.fn(), replace: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { AttendeeCommunityBoard, type AttendeeCommunityBoardData } from "@/components/attendee-community-board";
import { mount, typeInto, type Mounted } from "./helpers/dom-render";

/** Posting while a photo is chosen but not sent must not reload the page and drop it. Synthetic data. */

const community: AttendeeCommunityBoardData = {
  eventId: "event-1", eventName: "Synthetic Retreat", closed: false, closesAt: "2027-06-10T17:00:00.000Z", expired: false, deletesAt: "2028-06-10T17:00:00.000Z",
  settings: { isEnabled: true, allowNewPosts: true, allowReplies: true, conductVersion: 1, conductText: "Be kind.", retentionDays: 90 },
  participation: { conductAccepted: true, notificationPreference: "REPLIES" },
  posts: [], nextPostCursor: null, notifications: [],
};
const newPost = {
  id: "post-new", parentId: null, body: "Synthetic new post", status: "PUBLISHED", topic: "GENERAL", pinned: false, amenCount: 0, hasAmen: false,
  createdAt: "2027-05-01T15:00:00.000Z", authorName: "Synthetic Person", isOwn: true, isReported: false, authorDeleted: false, editedAt: null, replies: [], mentions: [], poll: null,
};

let mounted: Mounted;
const submit = async (form: HTMLFormElement) => {
  await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
};

beforeEach(() => {
  nav.refresh.mockReset();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) =>
    new Response(JSON.stringify(init?.method === "POST" ? {} : { posts: [newPost], nextPostCursor: null }), { status: 200 })));
});
afterEach(async () => {
  await mounted?.unmount();
  vi.unstubAllGlobals();
});

describe("community board with a chosen photo", () => {
  it("shows the new post and keeps the photo form as it was, without a reload", async () => {
    mounted = await mount(createElement(AttendeeCommunityBoard, {
      community, side: null, photos: { eventId: "event-1", href: "/photos", helpEmail: "help@example.org", canUpload: true, recent: [] },
    }));
    const { container } = mounted;
    const caption = container.querySelector<HTMLInputElement>('input[name="caption"]')!;
    await typeInto(caption, "Not sent yet");
    await act(async () => { caption.dispatchEvent(new Event("change", { bubbles: true })); });
    const box = container.querySelector<HTMLTextAreaElement>("#community-post-body")!;
    await typeInto(box, "Synthetic new post");
    await submit(box.closest("form")!);

    expect(nav.refresh).toHaveBeenCalled();
    expect(container.querySelector("#post-post-new")?.textContent).toContain("Synthetic new post");
    expect(container.textContent).toContain("Your post is up.");
    expect(container.querySelector<HTMLInputElement>('input[name="caption"]')!.value).toBe("Not sent yet");
    expect(box.closest("form")!.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  });
});

describe("community board with a typed removal request", () => {
  it("keeps the typed request, without a reload, when another post is made", async () => {
    const photoPost = { ...newPost, id: "post-photo", isOwn: false, photo: { id: "photo-1", state: "SHARED" as const } };
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) =>
      new Response(JSON.stringify(init?.method === "POST" ? {} : { posts: [newPost, photoPost], nextPostCursor: null }), { status: 200 })));
    mounted = await mount(createElement(AttendeeCommunityBoard, {
      community: { ...community, posts: [{ ...photoPost, status: "PUBLISHED" as const, topic: "GENERAL" as const }] }, side: null,
    }));
    const { container } = mounted;
    const detail = () => container.querySelector<HTMLTextAreaElement>('#post-post-photo textarea[name="detail"][rows="3"]')!;
    await typeInto(detail(), "Not sent yet");
    await act(async () => { detail().dispatchEvent(new Event("change", { bubbles: true })); });
    const box = container.querySelector<HTMLTextAreaElement>("#community-post-body")!;
    await typeInto(box, "Synthetic new post");
    await submit(box.closest("form")!);

    expect(nav.refresh).toHaveBeenCalled();
    expect(detail().value).toBe("Not sent yet");
    expect(detail().closest("details")!.open).toBe(true);
  });
});
