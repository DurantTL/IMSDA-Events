import { describe, expect, it, vi } from "vitest";

/** A password reset signs the person in, so a club role without two-step sign-in is sent its code then (#1410). Synthetic data only. */
const mocks = vi.hoisted(() => ({ signInCode: vi.fn(async () => ({ required: true, sent: true })), reset: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "pending" }), set: vi.fn(), delete: vi.fn() }) }));
vi.mock("@/modules/access/passwords", () => ({ hashPassword: async () => "hash", validateChosenPassword: async () => null }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/attendee-accounts/account-service", () => ({ completeAttendeePasswordReset: mocks.reset }));
vi.mock("@/modules/attendee-accounts/sign-in-code-issue", () => ({ startSignInCodeIfRequired: mocks.signInCode }));
vi.mock("@/modules/rate-limit/service", () => ({ checkAttendeeVerificationRateLimit: async () => ({ allowed: true, decisions: [] }) }));

import { POST } from "@/app/api/attendee/password-reset/complete/route";

const request = () => new Request("https://events.imsda.test/api/attendee/password-reset/complete", {
  method: "POST",
  body: JSON.stringify({ code: "123456", password: "synthetic-pass-phrase" }),
});

describe("password reset", () => {
  it("sends the sign-in code with the new session, and not for a refused reset", async () => {
    mocks.reset.mockResolvedValueOnce({ outcome: "rejected" });
    expect((await POST(request())).status).toBe(400);
    expect(mocks.signInCode).not.toHaveBeenCalled();
    mocks.reset.mockResolvedValueOnce({ outcome: "reset", accountId: "account-1", session: { token: "token-1", expiresAt: new Date() } });
    expect((await POST(request())).status).toBe(200);
    expect(mocks.signInCode).toHaveBeenCalledWith(expect.objectContaining({ accountId: "account-1", sessionToken: "token-1" }));
  });
});
