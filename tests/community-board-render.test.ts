import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));

import { AttendeeCommunityBoard, type AttendeeCommunityBoardData } from "@/components/attendee-community-board";

const community: AttendeeCommunityBoardData = {
  eventId: "event-1", eventName: "Synthetic Retreat", closed: false, closesAt: "2026-11-10T17:00:00.000Z", expired: false, deletesAt: "2027-10-11T17:00:00.000Z",
  settings: { isEnabled: true, allowNewPosts: true, allowReplies: true, conductVersion: 1, conductText: "Be kind.", retentionDays: 90 },
  participation: { conductAccepted: true, notificationPreference: "REPLIES" },
  posts: [{
    id: "post-1", parentId: null, body: "Who is driving from Ames?", status: "PUBLISHED", topic: "RIDES", pinned: true,
    amenCount: 2, hasAmen: true, createdAt: "2026-10-08T15:00:00.000Z", authorName: "Synthetic Person",
    isOwn: false, isReported: false, authorDeleted: false, editedAt: null, photo: null, replies: [], mentions: [], poll: null,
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

  it("is read-only once closed: posts, report and own delete, nothing to add", () => {
    const own = { ...community.posts[0]!, id: "post-2", body: "My own note", isOwn: true };
    const html = render({ closed: true, posts: [community.posts[0]!, own] });
    for (const text of ["This community is read-only", "until October 11, 2027", "Who is driving from Ames?", "2 Amen", "Report", "Delete", "Search attendee posts", "All topics"]) expect(html).toContain(text);
    for (const text of ["Start a conversation", "Reply", "Edit", "lucide-heart", "All new activity", "Post reply"]) expect(html).not.toContain(text);
  });

  it("says what still changes on photos, and offers the staff preview no report or delete", () => {
    const closed = { closed: true, photosOn: true, settings: { ...community.settings, retentionDays: 365 } };
    const html = render(closed);
    expect(html).toContain("Photo posts are removed sooner, 90 days after the event.");
    expect(html).toContain("may still appear once staff approve them");
    expect(render({ ...closed, photosOn: false })).not.toContain("may still appear");
    const staff = render(closed, "/account/events/synthetic/community?preview=staff");
    expect(staff).toContain("Attendees can read it until");
    expect(staff).not.toContain("report a post");
  });

  it.each([
    ["the posts are due for deletion", { expired: true }, "Thank you for being part of it"],
    ["the agreement was never accepted", { participation: { conductAccepted: false, notificationPreference: "REPLIES" as const } }, "accepted the latest community agreement"],
  ])("shows only the closed state once closed and %s", (_label, over, text) => {
    const html = render({ closed: true, posts: [], ...over });
    expect(html).toContain("This community has closed");
    expect(html).toContain(text);
    for (const hidden of ["Start a conversation", "Search attendee posts", "Accept and join", "read-only"]) expect(html).not.toContain(hidden);
  });

  it("gives the staff preview nothing to post or react with", () => {
    const html = render({}, "/account/events/synthetic/community?preview=staff");
    expect(html).toContain("Who is driving from Ames?");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("aria-pressed");
    expect(html).toContain("preview=staff&amp;topic=rides");
  });
});
