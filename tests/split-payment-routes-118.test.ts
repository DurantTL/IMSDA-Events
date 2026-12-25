import { beforeEach, describe, expect, it, vi } from "vitest";

/** Who is refused at the two split-payment routes (#118). Synthetic values only. */
const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  findActiveMembership: vi.fn(),
  recordSplitPayment: vi.fn(),
  getSplitPaymentsSwitch: vi.fn(),
  setSplitPaymentsEnabled: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.findActiveMembership }));
vi.mock("@/modules/payments/split-payment-repository", async () => ({
  SplitPaymentError: class SplitPaymentError extends Error {
    constructor(public readonly code: string) { super(code); }
  },
  recordSplitPayment: mocks.recordSplitPayment,
}));
vi.mock("@/modules/payments/split-payment-switch", () => ({
  getSplitPaymentsSwitch: mocks.getSplitPaymentsSwitch,
  setSplitPaymentsEnabled: mocks.setSplitPaymentsEnabled,
}));

import { POST } from "@/app/api/events/[eventId]/split-payments/route";
import { GET, PATCH } from "@/app/api/admin/platform-settings/split-payments/route";
import { SplitPaymentError } from "@/modules/payments/split-payment-repository";

const origin = "https://events.imsda.test";
const context = { params: Promise.resolve({ eventId: "evt_1" }) };
const request = (path: string, method: string, body: unknown, from = origin) => new Request(`${origin}${path}`, {
  method,
  headers: { "content-type": "application/json", origin: from },
  body: JSON.stringify(body),
});
const valid = {
  amountCents: 3_000, method: "CHECK", reference: "1001", reason: "Synthetic check", idempotencyKey: "synthetic-key-1",
  portions: [{ registrationId: "reg_1", amountCents: 1_000 }, { registrationId: "reg_2", amountCents: 1_000 }],
};
const post = (body: unknown = valid, from?: string) => POST(request("/api/events/evt_1/split-payments", "POST", body, from), context);
const patch = (body: unknown, from?: string) => PATCH(request("/api/admin/platform-settings/split-payments", "PATCH", body, from));

const signIn = (globalRole: string | null = null) => mocks.getCurrentSession.mockResolvedValue({ user: { id: "usr_1", email: "staff@example.test", displayName: "Staff", globalRole } });
const asRole = (role: string) => {
  signIn();
  mocks.findActiveMembership.mockResolvedValue({ eventId: "evt_1", userId: "usr_1", role, status: "ACTIVE", permissions: [] });
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordSplitPayment.mockResolvedValue({ splitPayments: [], replayedAt: null });
  mocks.setSplitPaymentsEnabled.mockResolvedValue({ enabled: true, setAt: null });
});

describe("recording a shared payment (#118)", () => {
  it("records for finance", async () => {
    asRole("FINANCE_MANAGER");
    expect((await post()).status).toBe(201);
    expect(mocks.recordSplitPayment).toHaveBeenCalledTimes(1);
  });

  it("refuses a signed-out caller, staff without finance, and someone with no membership", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    expect((await post()).status).toBe(401);
    for (const role of ["REGISTRATION_MANAGER", "CHECK_IN_STAFF", "READ_ONLY_STAFF", "KITCHEN_STAFF"]) {
      asRole(role);
      expect((await post()).status, role).toBe(403);
    }
    signIn();
    mocks.findActiveMembership.mockResolvedValue(null);
    expect((await post()).status).toBe(403);
    expect(mocks.recordSplitPayment).not.toHaveBeenCalled();
  });

  it("refuses another origin, a bad body and shares above the amount", async () => {
    asRole("FINANCE_MANAGER");
    expect((await post(valid, "https://elsewhere.example")).status).toBe(403);
    expect((await post({ ...valid, amountCents: 1_500 })).status).toBe(400);
    expect((await post({ ...valid, portions: valid.portions.slice(0, 1) })).status).toBe(400);
    expect(mocks.recordSplitPayment).not.toHaveBeenCalled();
  });

  it("answers 200, not 201, for a replay and says when it was saved", async () => {
    asRole("FINANCE_MANAGER");
    mocks.recordSplitPayment.mockResolvedValue({ splitPayments: [], replayedAt: "2027-01-01T12:00:00.000Z" });
    const response = await post();
    expect(response.status).toBe(200);
    expect((await response.json()).replayedAt).toBe("2027-01-01T12:00:00.000Z");
  });

  it("answers 403 while the switch is off", async () => {
    asRole("FINANCE_MANAGER");
    mocks.recordSplitPayment.mockRejectedValue(new SplitPaymentError("SPLIT_PAYMENTS_OFF"));
    expect((await post()).status).toBe(403);
  });
});

describe("the shared payments switch (#118)", () => {
  it("is for system administrators only", async () => {
    for (const user of [null, { id: "usr_1", globalRole: null }]) {
      mocks.getCurrentSession.mockResolvedValue({ user });
      expect((await patch({ enabled: true })).status).toBe(403);
      expect((await GET(new Request(`${origin}/api/admin/platform-settings/split-payments`))).status).toBe(403);
    }
    expect(mocks.setSplitPaymentsEnabled).not.toHaveBeenCalled();
    signIn("SYSTEM_ADMIN");
    expect((await patch({ enabled: true }, "https://elsewhere.example")).status).toBe(403);
    expect((await patch({ enabled: "yes" })).status).toBe(400);
    expect((await patch({ enabled: true })).status).toBe(200);
    expect(mocks.setSplitPaymentsEnabled).toHaveBeenCalledTimes(1);
  });
});
