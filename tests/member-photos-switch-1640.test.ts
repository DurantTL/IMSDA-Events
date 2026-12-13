import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ upsert: vi.fn(), findUnique: vi.fn(), audit: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    $transaction: (callback: (tx: unknown) => Promise<unknown>) => callback({ platformSettings: { findUnique: mocks.findUnique, upsert: mocks.upsert } }),
  }),
}));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));

import { ClubMemberPhotosSwitchError, setClubMemberPhotosEnabled } from "@/modules/profile-photos/switch";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findUnique.mockResolvedValue({ clubMemberPhotosEnabled: false });
});

describe("the director-added photos switch (#1640)", () => {
  it("refuses to turn on while the consent wording is a placeholder, and writes nothing", async () => {
    await expect(setClubMemberPhotosEnabled(true, "admin")).rejects.toBeInstanceOf(ClubMemberPhotosSwitchError);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("turns off, with an audit row", async () => {
    mocks.findUnique.mockResolvedValue({ clubMemberPhotosEnabled: true });
    await expect(setClubMemberPhotosEnabled(false, "admin")).resolves.toMatchObject({ enabled: false });
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ metadata: { before: true, after: false } }), expect.anything());
  });
});
