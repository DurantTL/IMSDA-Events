import { describe, expect, it } from "vitest";
import { typeFillLabel } from "@/modules/lodging/nearly-full";

const nights = ["2027-06-15", "2027-06-16"];
const limits = (first: number | null, second: number | null) => ({ [nights[0]!]: first, [nights[1]!]: second });
const taken = (first: number, second: number) => new Map([[nights[0]!, first], [nights[1]!, second]]);

describe("the nearly full label on a lodging type", () => {
  it("goes by the busiest night, from five spots left down to full", () => {
    expect(typeFillLabel(limits(20, 20), taken(2, 14), nights)).toBeNull();
    expect(typeFillLabel(limits(20, 20), taken(2, 15), nights)).toBe("Nearly full: 5 left");
    expect(typeFillLabel(limits(20, 20), taken(22, 0), nights)).toBe("Full");
  });

  it("stays quiet with no limit, or for a small type nobody has taken from", () => {
    expect(typeFillLabel(limits(null, null), taken(50, 50), nights)).toBeNull();
    expect(typeFillLabel(limits(3, 3), undefined, nights)).toBeNull();
  });
});
