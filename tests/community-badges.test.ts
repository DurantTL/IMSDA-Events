import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const current = vi.hoisted(() => ({ account: null as null | Record<string, unknown>, via: "attendee", pending: false }));
const set = vi.hoisted(() => vi.fn(async () => true));

vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: vi.fn(async () => ({ account: current.account, via: current.via })) }));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({ attendeeSignInStepPending: vi.fn(async () => current.pending) }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/community/points", () => ({ setBadgeSharing: set }));

import { PATCH } from "@/app/api/attendee/community-points/sharing/route";
import { CommunityBadges } from "@/components/community-badges";

const patch = (body: unknown) => PATCH(new Request("http://test.local/api/attendee/community-points/sharing", { method: "PATCH", body: JSON.stringify(body) }));

beforeEach(() => {
  set.mockClear();
  set.mockResolvedValue(true);
  Object.assign(current, { account: { id: "a" }, via: "attendee", pending: false });
});

describe("showing community badges", () => {
  it("changes only the signed-in account's own choice", async () => {
    expect((await patch({ showToOthers: true, accountId: "other" })).status).toBe(200);
    expect(set).toHaveBeenCalledWith("a", true);
  });

  it("refuses everyone else", async () => {
    expect((await patch({ showToOthers: "yes" })).status).toBe(400);
    current.via = "staff";
    expect((await patch({ showToOthers: true })).status).toBe(401);
    current.via = "attendee";
    current.account = null;
    expect((await patch({ showToOthers: true })).status).toBe(401);
    current.account = { id: "teen", minorYouth: true };
    expect((await patch({ showToOthers: true })).status).toBe(403);
    current.account = { id: "a" };
    current.pending = true;
    expect((await patch({ showToOthers: true })).status).toBe(403);
    expect(set).not.toHaveBeenCalled();
    current.pending = false;
    set.mockResolvedValue(false);
    expect((await patch({ showToOthers: true })).status).toBe(403);
  });

  it("names each badge in words and shows nothing otherwise", () => {
    const html = renderToStaticMarkup(createElement(CommunityBadges, { badges: ["first-event", "photo"] }));
    expect(html).toContain("First event");
    expect(html).toContain("Shared a photo");
    expect(html).toContain('aria-label="Badges"');
    expect(html).not.toContain("point");
    expect(renderToStaticMarkup(createElement(CommunityBadges, { badges: [] }))).toBe("");
  });
});
