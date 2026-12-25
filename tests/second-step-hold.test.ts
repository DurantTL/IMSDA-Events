import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getPrisma: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/modules/account-merge/staff-attendee-link", () => ({ linkAttendeeSideAtActivation: vi.fn(async () => "created") }));

import { authenticateWithPassword, resetPassword } from "@/modules/access/auth-service";
import { lowCostPasswordHash } from "@/tests/support/low-cost-password-hash";

const password = "correct-horse-battery-staple";
const account = {
  globalRole: "SYSTEM_ADMIN" as string | null,
  memberships: [] as Array<{ role: string }>,
  clubsAdministratorGrant: null,
  youthAdministratorGrant: null,
  unionAdministratorGrant: null,
  mfaEnrollment: null as { status: string } | null,
};

function reset(options: { passkeys: number; activating?: boolean; facts?: Partial<typeof account> }) {
  const tx = {
    passwordResetToken: { updateMany: vi.fn(async () => ({ count: 1 })) },
    authCredential: { update: vi.fn(async (args: { data: Record<string, unknown> }) => args) },
    user: {
      updateMany: vi.fn(async () => ({ count: options.activating ? 1 : 0 })),
      findUnique: vi.fn(async () => ({ ...account, ...options.facts })),
    },
    userSession: { updateMany: vi.fn(async () => ({ count: 0 })) },
    checkInStation: { updateMany: vi.fn(async () => ({ count: 0 })) },
    userPasskey: { updateMany: vi.fn(async () => ({ count: options.passkeys })) },
    mfaChallenge: { updateMany: vi.fn(async () => ({ count: 0 })) },
    auditLog: { create: vi.fn(async () => ({})) },
  };
  mocks.getPrisma.mockReturnValue({
    passwordResetToken: { findUnique: async () => ({ id: "t1", userId: "u1", purpose: "PASSWORD_RESET", usedAt: null, expiresAt: new Date(Date.now() + 60_000) }) },
    $transaction: async (work: (client: typeof tx) => unknown) => work(tx),
  });
  return tx;
}

const held = (tx: ReturnType<typeof reset>) => tx.authCredential.update.mock.calls.some(([args]) => Boolean(args.data.secondStepHeldAt));

beforeEach(() => vi.clearAllMocks());

describe("a password reset that removes the only second step", () => {
  it("holds sign-in for an account that requires one, and audits it", async () => {
    const tx = reset({ passkeys: 1 });
    expect(await resetPassword("raw-token", password)).toBe("held");
    expect(held(tx)).toBe(true);
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "STAFF_SIGN_IN_HELD_FOR_TWO_STEP_RESET", entityId: "u1" }) });
  });

  it.each([
    ["an authenticator remains", { passkeys: 1, facts: { mfaEnrollment: { status: "ACTIVE" } } }],
    ["no second step is required", { passkeys: 1, facts: { globalRole: null } }],
    ["there was no passkey", { passkeys: 0 }],
    ["it is a first activation", { passkeys: 1, activating: true }],
  ])("does not hold sign-in when %s", async (_name, options) => {
    const tx = reset(options);
    expect(await resetPassword("raw-token", password)).toBe(true);
    expect(held(tx)).toBe(false);
  });
});

describe("sign-in while waiting for a two-step reset", () => {
  function signIn(secondStepHeldAt: Date | null) {
    mocks.getPrisma.mockReturnValue({
      user: {
        findUnique: async () => ({
          ...account,
          id: "u1",
          accountStatus: "ACTIVE",
          passkeys: [],
          credential: { id: "c1", passwordHash: lowCostPasswordHash(password), failedAttempts: 0, lockedUntil: null, disabledAt: null, secondStepHeldAt },
        }),
      },
      authCredential: { update: async () => ({}), updateMany: async () => ({ count: 0 }) },
    });
    return authenticateWithPassword("admin@example.test", password, null);
  }

  it("stops instead of offering two-step setup", async () => {
    expect(await signIn(new Date())).toEqual({ outcome: "two_step_reset_required", userId: "u1" });
  });

  it("offers setup as before once it is cleared", async () => {
    expect(await signIn(null)).toEqual({ outcome: "mfa", userId: "u1", gate: "enrol" });
  });
});
