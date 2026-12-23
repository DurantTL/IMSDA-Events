import { describe, expect, it, vi } from "vitest";
import { AccessDeniedError } from "@/modules/access/authorization";

const mocks = vi.hoisted(() => ({ admin: vi.fn(), fetchList: vi.fn(), save: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/organizations/access", () => ({ requireSystemAdministrator: mocks.admin }));
vi.mock("@/modules/organizations/repository", () => ({ OrganizationOperationError: class extends Error {} }));
vi.mock("@/modules/organizations/eadventist-sync-repository", () => ({
  fetchEadventistList: mocks.fetchList, saveEadventistList: mocks.save, reviewEadventistList: vi.fn(), discardEadventistList: vi.fn(),
}));

import { POST } from "@/app/api/admin/organizations/eadventist-sync/route";

const post = (body: unknown) => POST(new Request("http://localhost/api/admin/organizations/eadventist-sync", { method: "POST", body: JSON.stringify(body) }));

describe("eAdventist sync route (#246)", () => {
  it("refuses anyone who is not a system administrator before doing anything", async () => {
    mocks.admin.mockRejectedValue(new AccessDeniedError("No.", 403, "PERMISSION_DENIED"));
    for (const body of [{ action: "fetch", list: "OFFICERS" }, { action: "save", id: "f1", version: "0".repeat(64) }]) {
      expect((await post(body)).status).toBe(403);
    }
    expect(mocks.fetchList).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("saves only on an explicit save", async () => {
    mocks.admin.mockResolvedValue({ id: "u1" });
    mocks.fetchList.mockResolvedValue({ id: "f1" });
    expect((await post({ action: "fetch", list: "OFFICERS" })).status).toBe(200);
    expect(mocks.save).not.toHaveBeenCalled();
    expect((await post({ action: "apply", id: "f1" })).status).toBe(400);
  });
});
