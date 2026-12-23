import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ session: vi.fn(), get: vi.fn(), set: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.session }));
vi.mock("@/modules/i18n/switch", () => ({ getSpanishPagesSwitch: mocks.get, setSpanishPagesEnabled: mocks.set }));

import { GET, PATCH } from "@/app/api/admin/platform-settings/spanish-pages/route";

const url = "http://localhost:3000/api/admin/platform-settings/spanish-pages";
const patch = (body: string, origin = "http://localhost:3000") =>
  PATCH(new Request(url, { method: "PATCH", headers: { origin, "content-type": "application/json" }, body }));

beforeEach(() => {
  vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
  mocks.session.mockReset().mockResolvedValue({ user: { id: "usr_system", globalRole: "SYSTEM_ADMIN" } });
  mocks.get.mockReset().mockResolvedValue({ enabled: false, setAt: null });
  mocks.set.mockReset().mockResolvedValue({ enabled: true, setAt: "2027-01-01T00:00:00.000Z" });
});

describe("the Spanish pages switch route (#2057)", () => {
  it("lets a system administrator read and change it", async () => {
    expect((await GET(new Request(url))).status).toBe(200);
    expect((await patch('{"enabled":true}')).status).toBe(200);
    expect(mocks.set).toHaveBeenCalledWith(true, "usr_system");
  });

  it.each([null, { id: "usr_staff", globalRole: "STAFF" }])("refuses %o with 403", async (user) => {
    mocks.session.mockResolvedValue({ user });
    expect((await GET(new Request(url))).status).toBe(403);
    expect((await patch('{"enabled":true}')).status).toBe(403);
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("refuses a request from another origin", async () => {
    expect((await patch('{"enabled":true}', "https://elsewhere.example")).status).toBe(403);
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it.each(["not json", "{}", '{"enabled":"yes"}', '{"enabled":true,"extra":1}'])("answers 400 to the body %s", async (body) => {
    expect((await patch(body)).status).toBe(400);
    expect(mocks.set).not.toHaveBeenCalled();
  });
});
