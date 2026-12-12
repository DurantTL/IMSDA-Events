import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { findOrCreatePendingStaffUser } from "@/modules/access/membership-repository";

function client(existing: { id: string; credential: { id: string } | null } | null) {
  return {
    user: {
      findUnique: vi.fn().mockResolvedValue(existing),
      create: vi.fn().mockResolvedValue({ id: "new-user", credential: { id: "cred-1" } }),
      update: vi.fn().mockResolvedValue({}),
    },
    authCredential: { create: vi.fn().mockResolvedValue({}) },
  };
}

describe("adding a colleague by email", () => {
  it("keeps an existing person's name", async () => {
    const tx = client({ id: "user-1", credential: { id: "cred-1" } });

    const result = await findOrCreatePendingStaffUser(
      tx as never,
      { email: "Sample@Example.test", displayName: "Another Name" },
      "hash",
    );

    expect(result).toMatchObject({ userId: "user-1", created: false });
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.user.create).not.toHaveBeenCalled();
  });

  it("uses the given name for a new login", async () => {
    const tx = client(null);

    const result = await findOrCreatePendingStaffUser(
      tx as never,
      { email: "new@example.test", displayName: " New Person " },
      "hash",
    );

    expect(result).toMatchObject({ userId: "new-user", created: true });
    expect(tx.user.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ displayName: "New Person" }) }),
    );
  });
});
