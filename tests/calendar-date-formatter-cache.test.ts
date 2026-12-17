import { describe, expect, it, vi } from "vitest";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";

describe("calendarDateInEventTimeZone", () => {
  it("gives the calendar day in the event's own time zone", () => {
    const lateEveningCentral = new Date("2027-01-16T03:30:00Z");
    expect(calendarDateInEventTimeZone(lateEveningCentral, "America/Chicago")).toBe("2027-01-15");
    expect(calendarDateInEventTimeZone(lateEveningCentral, "UTC")).toBe("2027-01-16");
  });

  it("still rejects an unknown time zone every time", () => {
    expect(() => calendarDateInEventTimeZone(new Date(), "Not/AZone")).toThrow(RangeError);
    expect(() => calendarDateInEventTimeZone(new Date(), "Not/AZone")).toThrow(RangeError);
  });

  it("builds one formatter per time zone, however many dates a page asks for", () => {
    const zone = "America/Denver";
    const Real = Intl.DateTimeFormat;
    const constructed = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (this: unknown, ...args: ConstructorParameters<typeof Real>) {
      return new Real(...args);
    } as unknown as typeof Real);
    try {
      for (let day = 1; day <= 50; day += 1) calendarDateInEventTimeZone(new Date(Date.UTC(2027, 0, day, 12)), zone);
      expect(constructed.mock.calls.length).toBe(1);
    } finally {
      constructed.mockRestore();
    }
  });
});
