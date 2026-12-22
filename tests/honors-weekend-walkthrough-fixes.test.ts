import { describe, expect, it } from "vitest";
import { attendeeTypeWord } from "@/modules/background-checks/display";

describe("Sterling follow-up shows a person's type in words", () => {
  it("uses the club roster's type when the person came from a roster", () => {
    expect(attendeeTypeWord({ attendeeType: "ATTENDEE", rosterAttendeeType: "STAFF" })).toBe("Staff");
  });

  it("never shows a raw code for someone who is not on a roster", () => {
    expect(attendeeTypeWord({ attendeeType: "ATTENDEE", rosterAttendeeType: null })).toBe("Attendee");
    expect(attendeeTypeWord({ attendeeType: "ADULT" })).toBe("Adult");
  });
});
