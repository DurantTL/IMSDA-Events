import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccessDeniedError } from "@/modules/access/authorization";

const requireClubsAdministration = vi.fn();
const combineClassListEntries = vi.fn();

vi.mock("@/modules/organizations/access", () => ({ requireClubsAdministration: () => requireClubsAdministration() }));
vi.mock("@/modules/honors/combine-repository", () => ({ combineClassListEntries: (...args: unknown[]) => combineClassListEntries(...args) }));
vi.mock("@/modules/honors/api-errors", () => ({
  honorApiError: (error: unknown) => Response.json({}, { status: error instanceof AccessDeniedError ? error.status : 500 }),
}));

const call = async (origin: string) => {
  const { POST } = await import("@/app/api/admin/honors/combine/route");
  return POST(new Request("http://localhost:3000/api/admin/honors/combine", {
    method: "POST",
    headers: { "Content-Type": "application/json", origin, host: "localhost:3000" },
    body: JSON.stringify({ pairs: [{ fromId: "a", intoId: "b" }] }),
  }));
};

describe("combine honors route", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuses someone without clubs administration and another site's request", async () => {
    requireClubsAdministration.mockRejectedValue(new AccessDeniedError("No access", 403, "PERMISSION_DENIED"));
    expect((await call("http://localhost:3000")).status).toBe(403);
    expect((await call("https://elsewhere.example")).status).toBe(403);
    expect(combineClassListEntries).not.toHaveBeenCalled();
  });
});
