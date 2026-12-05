import { describe, expect, it } from "vitest";
import { groupMadeFormsByYear } from "@/modules/club-made-forms/past-years";

// #2099: club-made forms follow "Start the new year". Pure grouping; synthetic rows only.
const forms = [
  { id: "a", clubYear: "2026-27" },
  { id: "b", clubYear: "2025-26" },
  { id: "c", clubYear: "2024-25" },
  { id: "d", clubYear: "2025-26" },
];

describe("club-made forms by year (#2099)", () => {
  it("keeps every form current until the club has started the new year", () => {
    const grouped = groupMadeFormsByYear(forms, null);
    expect(grouped.current.map((form) => form.id)).toEqual(["a", "b", "c", "d"]);
    expect(grouped.pastYears).toEqual([]);
  });

  it("moves earlier years into Past years, newest first, keeping order inside a year", () => {
    const grouped = groupMadeFormsByYear(forms, "2026-27");
    expect(grouped.current.map((form) => form.id)).toEqual(["a"]);
    expect(grouped.pastYears.map((year) => [year.clubYear, year.forms.map((form) => form.id)])).toEqual([["2025-26", ["b", "d"]], ["2024-25", ["c"]]]);
  });

  it("leaves a form from the started year or later current", () => {
    const grouped = groupMadeFormsByYear(forms, "2025-26");
    expect(grouped.current.map((form) => form.id)).toEqual(["a", "b", "d"]);
    expect(grouped.pastYears.map((year) => year.clubYear)).toEqual(["2024-25"]);
  });
});
