import { beforeEach, describe, expect, it, vi } from "vitest";

// Youth seats or per-club limit on several classes at once. Synthetic data only.

const mocks = vi.hoisted(() => ({
  rejectCrossOriginRequest: vi.fn(),
  requireHonorPermission: vi.fn(),
  bulkUpdateHonorOfferings: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/honors/access", () => ({ requireHonorPermission: mocks.requireHonorPermission }));
vi.mock("@/modules/honors/repository", async () => {
  const actual = await vi.importActual<typeof import("@/modules/honors/repository")>("@/modules/honors/repository");
  return { ...actual, bulkUpdateHonorOfferings: mocks.bulkUpdateHonorOfferings };
});

import { PATCH } from "@/app/api/events/[eventId]/honors/offerings/route";
import { AccessDeniedError } from "@/modules/access/authorization";
import { honorOfferingBulkUpdateSchema, honorOfferingUpdateSchema } from "@/modules/honors/schemas";

const context = { params: Promise.resolve({ eventId: "site-b" }) };
const request = (body: unknown) => new Request("https://events.imsda.test/api/x", {
  method: "PATCH",
  headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
  body: JSON.stringify(body),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.requireHonorPermission.mockResolvedValue({ user: { id: "staff-1" } });
  mocks.bulkUpdateHonorOfferings.mockResolvedValue({ bulk: { updated: 2, unchanged: 0, skipped: [] } });
});

describe("changing several classes at once", () => {
  it("needs classes, a number, and nothing else", () => {
    expect(honorOfferingBulkUpdateSchema.parse({ offeringIds: ["o1", "o2"], capacity: 15 })).toEqual({ offeringIds: ["o1", "o2"], capacity: 15 });
    expect(honorOfferingBulkUpdateSchema.safeParse({ offeringIds: ["o1"] }).success).toBe(false);
    expect(honorOfferingBulkUpdateSchema.safeParse({ offeringIds: [], capacity: 15 }).success).toBe(false);
    expect(honorOfferingBulkUpdateSchema.safeParse({ offeringIds: ["o1", "o1"], capacity: 15 }).success).toBe(false);
    expect(honorOfferingBulkUpdateSchema.safeParse({ offeringIds: ["o1"], capacity: -1 }).success).toBe(false);
    expect(honorOfferingBulkUpdateSchema.safeParse({ offeringIds: ["o1"], capacity: 15, isActive: false }).success).toBe(false);
  });

  it("changes this event's classes as the signed-in user", async () => {
    const response = await PATCH(request({ offeringIds: ["o1", "o2"], capacity: 15 }), context);
    expect(response.status).toBe(200);
    expect(mocks.requireHonorPermission).toHaveBeenCalledWith("site-b");
    expect(mocks.bulkUpdateHonorOfferings).toHaveBeenCalledWith("site-b", { offeringIds: ["o1", "o2"], capacity: 15 }, "staff-1");
  });

  it("changes nothing without the event permission or from another origin", async () => {
    mocks.requireHonorPermission.mockRejectedValue(new AccessDeniedError("No.", 403, "PERMISSION_DENIED"));
    expect((await PATCH(request({ offeringIds: ["o1"], capacity: 15 }), context)).status).toBe(403);
    mocks.rejectCrossOriginRequest.mockReturnValue(Response.json({}, { status: 403 }));
    expect((await PATCH(request({ offeringIds: ["o1"], capacity: 15 }), context)).status).toBe(403);
    expect(mocks.bulkUpdateHonorOfferings).not.toHaveBeenCalled();
  });
});

describe("a class requirement", () => {
  it("holds a materials list with its line breaks", () => {
    const requirementNote = `Rope: 120 feet per Pathfinder\n${"Poles should be straight. ".repeat(40)}`.trim();
    expect(honorOfferingUpdateSchema.parse({ requirementNote })).toEqual({ requirementNote });
  });
});
