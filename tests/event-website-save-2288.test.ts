import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  upsert: vi.fn(),
  audit: vi.fn(),
  sections: [] as Array<{ kind: string; title: string; placement: string }>,
  requirePermission: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    $transaction: async (run: (tx: unknown) => Promise<void>) => run({
      eventContentSection: { findMany: async () => state.sections },
      eventWebsite: { upsert: state.upsert },
      auditLog: { create: state.audit },
    }),
    eventWebsite: { findUnique: async () => null },
    event: { findUnique: async () => ({ archivedAt: null, isBillingContainer: false }) },
  }),
}));
vi.mock("@/modules/access/authorization", async (original) => ({
  ...(await original<typeof import("@/modules/access/authorization")>()),
  requirePermission: state.requirePermission,
}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => ({ user: null }) }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: vi.fn() }));

import { PUT } from "@/app/api/events/[eventId]/content/website/route";
import { AccessDeniedError } from "@/modules/access/authorization";

const put = (body: unknown) => PUT(
  new Request("http://localhost/api/events/event-1/content/website", { method: "PUT", body: JSON.stringify(body) }),
  { params: Promise.resolve({ eventId: "event-1" }) },
);

beforeEach(() => {
  vi.clearAllMocks();
  state.sections = [{ kind: "RICH_TEXT", title: "Schedule", placement: "PUBLIC_PAGE" }];
  state.requirePermission.mockResolvedValue({ user: { id: "user-1" } });
});

describe("saving the event website (#2288)", () => {
  it("needs the event content permission and writes nothing without it", async () => {
    state.requirePermission.mockRejectedValue(new AccessDeniedError("No access.", 403, "PERMISSION_DENIED"));
    const response = await put({ isEnabled: true, menu: [] });
    expect(response.status).toBe(403);
    expect(state.requirePermission).toHaveBeenCalledWith(expect.anything(), "event-1", "CONFIGURE_EVENT", expect.anything());
    expect(state.upsert).not.toHaveBeenCalled();
  });

  it("saves and audits a valid menu", async () => {
    const menu = [{ label: "Plan", type: "SECTION", value: "Schedule" }];
    expect((await put({ isEnabled: true, menu })).status).toBe(200);
    expect(state.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { eventId: "event-1" }, update: { isEnabled: true, menu } }));
    expect(state.audit).toHaveBeenCalledWith({ data: expect.objectContaining({ eventId: "event-1", actorUserId: "user-1", action: "EVENT_WEBSITE_UPDATED" }) });
  });

  it("refuses an unsafe link and a section the page does not have", async () => {
    expect((await put({ isEnabled: true, menu: [{ label: "Bad", type: "URL", value: "javascript:alert(1)" }] })).status).toBe(400);
    const response = await put({ isEnabled: true, menu: [{ label: "Gone", type: "SECTION", value: "Gone" }] });
    expect(response.status).toBe(400);
    expect((await response.json()).issues[0].path).toEqual(["menu", 0, "value"]);
    expect(state.upsert).not.toHaveBeenCalled();
  });
});
