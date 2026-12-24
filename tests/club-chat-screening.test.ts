import { describe, expect, it } from "vitest";
import { hasLapsedScreeningItem } from "@/modules/background-checks/issues";

describe("lapsed screening items", () => {
  it("counts undated or past screening and training items, not driving or future ones", () => {
    const today = "2027-01-15";
    for (const text of ["BGC", "Training", "training (01/01/27)", "Non-Driver, BGC (12/31/2026)"]) expect(hasLapsedScreeningItem(text, today)).toBe(true);
    for (const text of [null, "", "Non-Driver", "BGC (03/01/27)", "Training (01/15/2027)"]) expect(hasLapsedScreeningItem(text, today)).toBe(false);
  });
});
