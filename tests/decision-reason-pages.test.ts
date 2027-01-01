import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * A reason is emailed only when the page that sent it said so (`emailReason`), so a page opened before that label keeps
 * it back. Every page whose label says the reason is emailed must send the flag, or the label is wrong.
 */
describe("pages that say a reason is emailed send the flag", () => {
  it.each([
    "components/adventurer-report-review.tsx",
    "components/cancellation-requests-workspace.tsx",
    "components/club-form-deletion-requests-admin.tsx",
    "components/conference-club-orders-workspace.tsx",
    "components/day-passes-staff.tsx",
    "components/lodging-assignments-panels.tsx",
    "components/lodging-requests-workspace.tsx",
    "components/meals-workspace.tsx",
    "components/merchandise-order-actions.tsx",
    "components/parent-signup-queue.tsx",
  ])("%s", (file) => {
    expect(readFileSync(file, "utf8")).toContain("emailReason: true");
  });
});
