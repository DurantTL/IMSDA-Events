import { beforeEach, describe, expect, it, vi } from "vitest";

/** Who the device route turns away. Synthetic ids only. */
const mocks = vi.hoisted(() => ({ on: vi.fn(), attendee: vi.fn(), step: vi.fn(), groups: vi.fn(), perform: vi.fn(), limit: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: <T>(handler: T) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.attendee }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSignInStep: mocks.step }));
vi.mock("@/modules/club-chat/switch", () => ({ isClubChatEnabled: mocks.on }));
vi.mock("@/modules/organizations/access", () => ({ requireClubsAdministration: vi.fn() }));
vi.mock("@/modules/club-chat/push", () => ({ performPushAction: mocks.perform }));
vi.mock("@/modules/club-chat/repository", () => ({ listChatGroups: mocks.groups }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubChatRateLimit: mocks.limit }));

import { POST } from "@/app/api/attendee/club-chat/push/route";
import { chatNotFound } from "@/modules/club-chat/errors";

const subscribe = () => POST(new Request("https://events.test/api", {
  method: "POST",
  body: JSON.stringify({ action: "SUBSCRIBE", endpoint: "https://fcm.googleapis.com/fcm/send/synthetic", p256dh: "A".repeat(87), auth: "B".repeat(22) }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.on.mockResolvedValue(true);
  mocks.attendee.mockResolvedValue({ account: { id: "a1" }, via: "attendee", sessionId: "s1" });
  mocks.step.mockResolvedValue("OK");
  mocks.groups.mockResolvedValue([{ id: "g1" }]);
  mocks.perform.mockResolvedValue({ on: true });
  mocks.limit.mockResolvedValue({ allowed: true });
});

describe("club group device route", () => {
  it("saves a device for a member with a usable group", async () => {
    expect((await subscribe()).status).toBe(200);
    expect(mocks.perform).toHaveBeenCalledWith("a1", "s1", expect.objectContaining({ action: "SUBSCRIBE" }));
  });

  it.each([
    ["signed out", 401, () => mocks.attendee.mockResolvedValue({ account: null, via: null, sessionId: null })],
    ["a youth account", 403, () => mocks.attendee.mockResolvedValue({ account: { id: "a1", minorYouth: true }, via: "attendee", sessionId: "s1" })],
    ["no usable group", 404, () => mocks.groups.mockResolvedValue([])],
    ["no membership the account can use", 404, () => mocks.groups.mockRejectedValue(chatNotFound())],
  ])("refuses %s and saves nothing", async (_name, status, arrange) => {
    arrange();
    expect((await subscribe()).status).toBe(status);
    expect(mocks.perform).not.toHaveBeenCalled();
  });
});
