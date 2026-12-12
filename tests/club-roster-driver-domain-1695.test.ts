import { describe, expect, it } from "vitest";
import { isMarkedNonDriver } from "@/modules/background-checks/issues";
import { canBeApprovedDriver, driverLabel } from "@/modules/club-rosters/domain";
import { rosterRowTools } from "@/modules/club-rosters/roster-view";

describe("approved-driver rules (#1695)", () => {
  it("allows adults and staff, never youth or underage", () => {
    expect(canBeApprovedDriver("STAFF")).toBe(true);
    expect(canBeApprovedDriver("ADULT")).toBe(true);
    expect(canBeApprovedDriver("YOUTH")).toBe(false);
    expect(canBeApprovedDriver("UNDERAGE")).toBe(false);
  });

  it("reads Non-Driver from the Sterling issues text in any spelling, and nothing else", () => {
    expect(isMarkedNonDriver("Non-Driver")).toBe(true);
    expect(isMarkedNonDriver("BGC (10/04/2026), non driver")).toBe(true);
    expect(isMarkedNonDriver("BGC, Training")).toBe(false);
    expect(isMarkedNonDriver(null)).toBe(false);
  });

  it("labels the mark, with Non-Driver winning over an earlier mark", () => {
    const marked = { attendeeType: "STAFF", approvedDriverOn: "2026-10-01" };
    expect(driverLabel(marked, false)).toBe("Approved driver (10/01/2026)");
    expect(driverLabel(marked, true)).toBe("Marked Non-Driver");
    expect(driverLabel({ attendeeType: "ADULT", approvedDriverOn: null }, false)).toBeNull();
    expect(driverLabel({ attendeeType: "ADULT", approvedDriverOn: null }, true)).toBe("Marked Non-Driver");
    expect(driverLabel({ attendeeType: "YOUTH", approvedDriverOn: "2026-10-01" }, true)).toBeNull();
  });

  it("offers the driver menu item only when asked, before Remove, and never on a read-only row", () => {
    const base = { readOnly: false, canEditContacts: true, hasHonors: false, hasHealthLink: false, hasHealthOnFileNote: false };
    expect(rosterRowTools(base).menu).toEqual(["remove"]);
    expect(rosterRowTools({ ...base, canSetDriver: true }).menu).toEqual(["driver", "remove"]);
    expect(rosterRowTools({ ...base, readOnly: true, canSetDriver: true }).menu).toEqual([]);
  });
});
