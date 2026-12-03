import { beforeEach, describe, expect, it, vi } from "vitest";

/** GET /api/staff/search/open/club-member/[memberId] (#2105): signed-in staff only, redirects to the page, never cached. Synthetic ids only. */

const mocks = vi.hoisted(() => ({ getCurrentSession: vi.fn(), open: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/staff-search/club-member-open", () => ({ openClubMemberFromSearch: mocks.open }));

import { GET } from "@/app/api/staff/search/open/club-member/[memberId]/route";

const staff = { id: "usr_synthetic_staff", globalRole: null };
const call = (memberId = "m_1") => GET(new Request(`https://events.imsda.test/api/staff/search/open/club-member/${memberId}`), { params: Promise.resolve({ memberId }) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getCurrentSession.mockResolvedValue({ user: staff });
});

describe("GET /api/staff/search/open/club-member/[memberId]", () => {
  it("answers 401 to a signed-out request and opens nothing", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    const response = await call();
    expect(response.status).toBe(401);
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it("opens as the signed-in account and redirects to the page, uncached", async () => {
    mocks.open.mockResolvedValue("/admin/organizations/club_a/club#member-m_1");
    const response = await call("m_1");
    expect(mocks.open).toHaveBeenCalledWith(staff, "m_1");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://events.imsda.test/admin/organizations/club_a/club#member-m_1");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 404 when the viewer may not open that member", async () => {
    mocks.open.mockResolvedValue(null);
    const response = await call();
    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 500 without details when opening fails", async () => {
    mocks.open.mockRejectedValue(new Error("db down"));
    const response = await call();
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toMatch(/db down/);
  });
});
