import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  findActiveMembership: vi.fn(),
  sendTestMessage: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.findActiveMembership }));
vi.mock("@/modules/communications/messaging-repository", () => ({
  sendTestMessage: mocks.sendTestMessage,
  MessagingError: class MessagingError extends Error {},
}));

import { POST } from "@/app/api/events/[eventId]/message-templates/[templateId]/test/route";

function send(confirmationCode: string) {
  return POST(
    new Request("https://events.example.test/api/test", {
      method: "POST",
      body: JSON.stringify({ recipientEmail: "preview@example.test", confirmationCode }),
    }),
    { params: Promise.resolve({ eventId: "event-1", templateId: "template-1" }) },
  );
}

function member(role: string, permissions: string[] = []) {
  mocks.findActiveMembership.mockResolvedValue({ id: "m-1", role, status: "ACTIVE", permissions });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentSession.mockResolvedValue({ user: { id: "user-1", globalRole: null } });
  mocks.sendTestMessage.mockResolvedValue({});
});

describe("test messages that name a registration", () => {
  it("lets a Communications Manager send a sample-data test", async () => {
    member("COMMUNICATIONS_MANAGER");
    expect((await send("")).status).toBe(201);
    expect(mocks.sendTestMessage).toHaveBeenCalledOnce();
  });

  it("asks for sensitive data and registration management to name a registration", async () => {
    member("COMMUNICATIONS_MANAGER");
    expect((await send("WR26-ONE")).status).toBe(403);
    member("COMMUNICATIONS_MANAGER", ["VIEW_SENSITIVE_DATA"]);
    expect((await send("WR26-ONE")).status).toBe(403);
    expect(mocks.sendTestMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["EVENT_ADMIN", []],
    ["COMMUNICATIONS_MANAGER", ["VIEW_SENSITIVE_DATA", "MANAGE_REGISTRATION"]],
  ])("allows %s with %j", async (role, permissions) => {
    member(role, permissions);
    expect((await send("WR26-ONE")).status).toBe(201);
    expect(mocks.sendTestMessage).toHaveBeenCalledOnce();
  });
});
