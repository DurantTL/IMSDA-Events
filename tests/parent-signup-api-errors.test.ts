import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { ClassSelectionError } from "@/modules/honors/enrollment-repository";
import { parentSignupApiError } from "@/modules/parent-signups/api-errors";

/** A parent sign-up approval words an overlapping class save for the director who is approving. */
describe("parentSignupApiError", () => {
  it("says the sign-up wasn't approved when the child's classes changed", async () => {
    const response = parentSignupApiError(new ClassSelectionError("SELECTIONS_CHANGED", "Changed since you opened this page."), "approve");
    expect(response.status).toBe(409);
    const body = await response.json() as { message: string };
    expect(body.message).toContain("the sign-up wasn't approved");
    expect(body.message).not.toContain("opened this page");
  });
});
