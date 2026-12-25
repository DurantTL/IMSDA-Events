import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getPrisma: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));

import { refusesAccountDisable, setAccountDisabled } from "@/modules/system-admin/account-status";

const base = {
  targetUserId: "user-2",
  actorUserId: "user-1",
  targetIsSystemAdmin: false,
  otherEnabledSystemAdminCount: 2,
};

describe("refusing to disable an account", () => {
  it("allows disabling an ordinary account", () => {
    expect(refusesAccountDisable(base)).toBeNull();
  });

  it("refuses disabling yourself", () => {
    // The one mistake nobody can undo from inside the application.
    expect(refusesAccountDisable({ ...base, targetUserId: "user-1" }))
      .toBe("CANNOT_DISABLE_SELF");
  });

  it("refuses removing the last system administrator who can sign in", () => {
    expect(refusesAccountDisable({
      ...base,
      targetIsSystemAdmin: true,
      otherEnabledSystemAdminCount: 0,
    })).toBe("LAST_SYSTEM_ADMIN");
  });

  it("allows disabling a system administrator while another can still sign in", () => {
    expect(refusesAccountDisable({
      ...base,
      targetIsSystemAdmin: true,
      otherEnabledSystemAdminCount: 1,
    })).toBeNull();
  });

  it("checks self before the administrator count", () => {
    // The last administrator disabling themselves must be refused for the
    // reason they can act on, not the one that sounds like someone else's
    // problem.
    expect(refusesAccountDisable({
      ...base,
      targetUserId: "user-1",
      targetIsSystemAdmin: true,
      otherEnabledSystemAdminCount: 0,
    })).toBe("CANNOT_DISABLE_SELF");
  });
});

describe("counting the system administrators who can sign in", () => {
  it("leaves out one who is waiting for a two-step reset", async () => {
    const count = vi.fn(async () => 0);
    mocks.getPrisma.mockReturnValue({
      user: { findUnique: async () => ({ id: "user-2", displayName: "Sample", email: "admin@example.test", globalRole: "SYSTEM_ADMIN", credential: { id: "c2", disabledAt: null } }) },
      $transaction: async (work: (tx: unknown) => unknown) => work({ user: { count } }),
    });
    await expect(setAccountDisabled("user-2", true, "user-1")).rejects.toMatchObject({ code: "LAST_SYSTEM_ADMIN" });
    expect(count).toHaveBeenCalledWith({ where: { globalRole: "SYSTEM_ADMIN", id: { not: "user-2" }, credential: { is: { disabledAt: null, secondStepHeldAt: null } } } });
  });
});
