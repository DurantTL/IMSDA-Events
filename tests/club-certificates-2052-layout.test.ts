import { describe, expect, it } from "vitest";
import { certificatesPerSheet, describePrintLayout, groupIntoPrintSheets, parseCertificateLayout } from "@/modules/club-certificates/layout";

describe("certificate sheet layouts (#2052)", () => {
  it("reads the layout and treats anything unknown as one per page", () => {
    expect(parseCertificateLayout("2")).toBe("2");
    expect(parseCertificateLayout("4")).toBe("4");
    expect(parseCertificateLayout("1")).toBe("1");
    for (const bad of [undefined, "", "3", "0", "two", "2 ", "<script>", ["x", "4"]]) expect(parseCertificateLayout(bad as string)).toBe("1");
    expect(parseCertificateLayout(["4", "2"])).toBe("4");
  });

  it("counts certificates per sheet", () => {
    expect([certificatesPerSheet("1"), certificatesPerSheet("2"), certificatesPerSheet("4")]).toEqual([1, 2, 4]);
  });

  it("groups certificates into sheets in order, leaving the last one partly empty", () => {
    const items = [1, 2, 3, 4, 5, 6, 7];
    expect(groupIntoPrintSheets(items, "1")).toHaveLength(7);
    expect(groupIntoPrintSheets(items, "2")).toEqual([[1, 2], [3, 4], [5, 6], [7]]);
    expect(groupIntoPrintSheets(items, "4")).toEqual([[1, 2, 3, 4], [5, 6, 7]]);
    expect(groupIntoPrintSheets([], "4")).toEqual([]);
  });

  it("describes the layout in the line above the sheets", () => {
    expect(describePrintLayout(1, "1")).toBe("1 certificate, one per page");
    expect(describePrintLayout(6, "1")).toBe("6 certificates, one per page");
    expect(describePrintLayout(6, "2")).toBe("6 certificates on 3 sheets");
    expect(describePrintLayout(1, "2")).toBe("1 certificate on 1 sheet");
    expect(describePrintLayout(5, "4")).toBe("5 certificates on 2 sheets");
  });
});
