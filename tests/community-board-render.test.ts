import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));

import { AttendeeCommunityBoard, type AttendeeCommunityBoardData } from "@/components/attendee-community-board";

const community: AttendeeCommunityBoardData = {
  eventId: "event-1", eventName: "Synthetic Retreat", closed: false, closesAt: "2026-11-10T17:00:00.000Z",
  settings: { isEnabled: true, allowNewPosts: true, allowReplies: true, conductVersion: 1, conductText: "Be kind.", retentionDays: 90 },
  participation: { conductAccepted: true, notificationPreference: "REPLIES" },
  posts: [{
    id: "post-1", parentId: null, body: "Who is driving from Ames?", status: "PUBLISHED", topic: "RIDES", pinned: true,
    amenCount: 2, hasAmen: true, createdAt: "2026-10-08T15:00:00.000Z", authorName: "Synthetic Person",
    isOwn: false, isReported: false, authorDeleted: false, editedAt: null, photo: null, replies: [],
  }],
  nextPostCursor: null,
  notifications: [],
};

const render = (over: Partial<AttendeeCommunityBoardData> = {}, previewPath?: string) => renderToStaticMarkup(
  createElement(AttendeeCommunityBoard, { community: { ...community, ...over }, previewPath, side: null }),
);

describe("community page body", () => {
  it("shows topics, the pinned post and the Amen toggle", () => {
    const html = render();
    for (const text of ["All topics", "Questions", "Rides", "Prayer", "Pinned", "Amen", "Start a conversation"]) expect(html).toContain(text);
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*?Amen/);
  });

  it("shows only the closed state once closed", () => {
    const html = render({ closed: true, posts: [] });
    expect(html).toContain("This community has closed");
    expect(html).not.toContain("Start a conversation");
    expect(html).not.toContain("Search attendee posts");
  });

  it("gives the staff preview nothing to post or react with", () => {
    const html = render({}, "/account/events/synthetic/community?preview=staff");
    expect(html).toContain("Who is driving from Ames?");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("aria-pressed");
    expect(html).toContain("preview=staff&amp;topic=rides");
  });
});
