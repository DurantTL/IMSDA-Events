import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  findActiveMembership: vi.fn(),
  resendRegistrationConfirmation: vi.fn(),
  getMessagingWorkspace: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.findActiveMembership }));
vi.mock("@/modules/communications/messaging-repository", () => ({
  resendRegistrationConfirmation: mocks.resendRegistrationConfirmation,
  getMessagingWorkspace: mocks.getMessagingWorkspace,
  MessagingError: class MessagingError extends Error {},
}));

import { POST } from "@/app/api/events/[eventId]/messages/[messageId]/resend-confirmation/route";

function resend(correctedRecipientEmail?: string) {
  return POST(
    new Request("https://events.example.test/api/resend", {
      method: "POST",
      body: JSON.stringify({ clientRequestId: "75458a17-b9f2-40e8-b2a4-dad1017bf950", correctedRecipientEmail }),
    }),
    { params: Promise.resolve({ eventId: "event-1", messageId: "message-1" }) },
  );
}

function member(role: string, permissions: string[] = []) {
  mocks.findActiveMembership.mockResolvedValue({ id: "m-1", role, status: "ACTIVE", permissions });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentSession.mockResolvedValue({ user: { id: "user-1", globalRole: null } });
  mocks.resendRegistrationConfirmation.mockResolvedValue({ messageId: "message-2" });
  mocks.getMessagingWorkspace.mockResolvedValue({});
});

describe("resending a registration confirmation", () => {
  it.each([undefined, ""])("lets a Communications Manager resend to the original recipient (%j)", async (address) => {
    member("COMMUNICATIONS_MANAGER");
    expect((await resend(address)).status).toBe(201);
    expect(mocks.resendRegistrationConfirmation).toHaveBeenCalledOnce();
  });

  it.each([[[]], [["VIEW_SENSITIVE_DATA"]], [["MANAGE_REGISTRATION"]]])(
    "asks for sensitive data and registration management to use a different address (%j)",
    async (permissions) => {
      member("COMMUNICATIONS_MANAGER", permissions);
      expect((await resend("corrected@example.test")).status).toBe(403);
      expect(mocks.resendRegistrationConfirmation).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["EVENT_ADMIN", []],
    ["COMMUNICATIONS_MANAGER", ["VIEW_SENSITIVE_DATA", "MANAGE_REGISTRATION"]],
  ])("allows a different address for %s with %j", async (role, permissions) => {
    member(role, permissions);
    expect((await resend("corrected@example.test")).status).toBe(201);
    expect(mocks.resendRegistrationConfirmation).toHaveBeenCalledOnce();
  });

  it("allows a system administrator to use a different address", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "user-1", globalRole: "SYSTEM_ADMIN" } });
    mocks.findActiveMembership.mockResolvedValue(null);
    expect((await resend("corrected@example.test")).status).toBe(201);
  });
});
