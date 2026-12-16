import { beforeEach, describe, expect, it, vi } from "vitest";

/** Sample-form management admits a system administrator and an active Clubs Administrator, and nobody else (Caleb, 2026-12-15). */
const mocks = vi.hoisted(() => ({ isActiveClubsAdministrator: vi.fn(), findMany: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ clubMadeFormSample: { findMany: mocks.findMany } }) }));
vi.mock("@/modules/access/admin-roles", () => ({ isActiveClubsAdministrator: mocks.isActiveClubsAdministrator }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));

import { listMadeFormSamplesForAdmin } from "@/modules/club-made-forms/samples";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findMany.mockResolvedValue([]);
});

describe("who may manage the sample forms", () => {
  it("admits a system administrator without a grant lookup", async () => {
    await expect(listMadeFormSamplesForAdmin({ id: "u1", globalRole: "SYSTEM_ADMIN" })).resolves.toEqual([]);
    expect(mocks.isActiveClubsAdministrator).not.toHaveBeenCalled();
  });

  it("admits an active Clubs Administrator", async () => {
    mocks.isActiveClubsAdministrator.mockResolvedValue(true);
    await expect(listMadeFormSamplesForAdmin({ id: "u2", globalRole: null })).resolves.toEqual([]);
  });

  it("refuses a revoked grant and plain staff", async () => {
    mocks.isActiveClubsAdministrator.mockResolvedValue(false);
    await expect(listMadeFormSamplesForAdmin({ id: "u3", globalRole: null })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
});
