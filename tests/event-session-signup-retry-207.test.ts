import { beforeEach, describe, expect, it, vi } from "vitest";

/** A sign-up that loses a deadlock or write conflict runs again instead of failing (#207). */
const mocks = vi.hoisted(() => ({ transaction: vi.fn(), attendee: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ $transaction: mocks.transaction, registrationAttendee: { findFirst: mocks.attendee } }) }));

import { staffSignUp } from "@/modules/event-sessions/signups";

const failure = (code: string) => Object.assign(new Error("synthetic"), { code });

describe("session sign-up retry (#207)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.attendee.mockResolvedValue({ registrationId: "r1" });
  });

  it("runs the save again after a deadlock", async () => {
    mocks.transaction.mockRejectedValueOnce(failure("40P01")).mockResolvedValue(undefined);
    await staffSignUp("e1", "t1", "a1", "u1");
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
  });

  it("gives up after four conflicts and never repeats another error", async () => {
    mocks.transaction.mockRejectedValue(failure("40001"));
    await expect(staffSignUp("e1", "t1", "a1", "u1")).rejects.toThrow("synthetic");
    expect(mocks.transaction).toHaveBeenCalledTimes(4);
    mocks.transaction.mockClear().mockRejectedValue(failure("23505"));
    await expect(staffSignUp("e1", "t1", "a1", "u1")).rejects.toThrow("synthetic");
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
  });
});
