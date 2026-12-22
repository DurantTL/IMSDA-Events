import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const findAssignment = vi.fn();
const findOffering = vi.fn();
const findRequirements = vi.fn();
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    honorInstructorClass: { findFirst: findAssignment },
    honorOffering: { findUniqueOrThrow: findOffering },
    requirementSet: { findFirst: findRequirements },
  }),
}));

import { getInstructorClassInfo } from "@/modules/honors/instructor-repository";

describe("getInstructorClassInfo", () => {
  beforeEach(() => {
    findAssignment.mockReset();
    findOffering.mockReset();
    findRequirements.mockReset();
  });

  it("refuses a class that isn't the account's own, before reading anything about it", async () => {
    findAssignment.mockResolvedValue(null);
    await expect(getInstructorClassInfo("account-1", "off-1")).rejects.toMatchObject({ code: "NOT_ASSIGNED" });
    expect(findOffering).not.toHaveBeenCalled();
  });

  it("returns the class limits and each honor, with no requirement text when none is imported", async () => {
    findAssignment.mockResolvedValue({ instructor: { eventId: "event-1" }, offering: { eventId: "event-1" } });
    findOffering.mockResolvedValue({
      capacity: 12,
      minimumAge: 10,
      minimumClassLevel: null,
      requirementNote: "Bring a flashlight",
      prerequisites: [{ honor: { name: "Knot Tying" } }],
      honors: [{ honor: { id: "honor-1", name: "Camping Skills I", description: "", category: null, skillLevel: 1 } }],
    });
    findRequirements.mockResolvedValue(null);
    await expect(getInstructorClassInfo("account-1", "off-1")).resolves.toEqual({
      capacity: 12,
      minimumAge: 10,
      minimumClassLevel: null,
      requirementNote: "Bring a flashlight",
      prerequisites: ["Knot Tying"],
      honors: [{ id: "honor-1", name: "Camping Skills I", description: "", category: null, skillLevel: 1, requirements: null }],
    });
  });
});
