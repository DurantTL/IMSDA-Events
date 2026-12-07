import { describe, expect, it } from "vitest";
import { compactDateRange, compactEventDateRange } from "@/modules/calendar/domain";

/** The compact event date range used on staff home, the event directory and the attendee account cards. */
describe("compact date range", () => {
  it("writes one day, one month, two months and two years", () => {
    expect(compactDateRange("2026-10-09", "2026-10-09")).toBe("Oct 9, 2026");
    expect(compactDateRange("2026-10-09", "2026-10-11")).toBe("Oct 9–11, 2026");
    expect(compactDateRange("2026-10-30", "2026-11-02")).toBe("Oct 30 – Nov 2, 2026");
    expect(compactDateRange("2026-12-30", "2027-01-02")).toBe("Dec 30, 2026 – Jan 2, 2027");
  });

  it("reads the days in the event's own time zone", () => {
    expect(compactEventDateRange(new Date("2027-04-24T02:00:00Z"), new Date("2027-04-26T02:00:00Z"), "America/Chicago")).toBe("Apr 23–25, 2027");
  });
});
