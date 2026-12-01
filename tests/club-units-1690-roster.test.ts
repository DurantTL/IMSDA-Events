import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClubRosterWorkspace } from "@/components/club-roster-workspace";
import type { RosterMemberRecord } from "@/modules/club-rosters/repository";

/** The roster with units (#1690): the Unit filter and each person's unit show only while the club has units on. Synthetic data only. */

function member(id: string, unitId?: string | null): RosterMemberRecord {
  return {
    id, firstName: "Pat", lastName: `Pathfinder-${id}`, attendeeType: "YOUTH", role: "", classLevel: null, gender: "FEMALE", status: "ACTIVE", source: "DIRECTOR",
    age: 12, reportedAge: null, birthDateNeeded: false, updatedAt: new Date("2026-09-01T00:00:00Z").toISOString(), ...(unitId !== undefined ? { unitId } : {}),
  };
}

const members = [member("a", "u1"), member("b", "u2"), member("c", null)];

function markup(props: Partial<Parameters<typeof ClubRosterWorkspace>[0]>) {
  return renderToStaticMarkup(createElement(ClubRosterWorkspace, { canSeeBirthDates: false, clubYear: "2026", initialMembers: members, organizationId: "org-1", readOnly: true, ...props }));
}

describe("the roster's units", () => {
  it("shows nothing about units for a club that has not switched them on", () => {
    const html = markup({});
    expect(html).not.toContain("roster-unit-filter");
    expect(html).not.toContain("Unit:");
  });

  it("offers a Unit filter and shows each person's unit while units are on", () => {
    const html = markup({ units: [{ id: "u1", name: "Blue Hawks" }, { id: "u2", name: "Red Hawks" }] });
    expect(html).toContain("roster-unit-filter");
    expect(html).toContain("All units");
    expect(html).toContain("No unit");
    expect(html).toContain("Unit: Blue Hawks");
    expect(html).toContain("Unit: Red Hawks");
    expect(html.match(/Unit: /g)).toHaveLength(2);
  });

  it("has no filter to offer before the club has made a unit, though units are on", () => {
    expect(markup({ units: [] })).not.toContain("roster-unit-filter");
  });

  it("opens already filtered when the address names a unit (a reload or shared link), and when it names no unit", () => {
    const units = [{ id: "u1", name: "Blue Hawks" }, { id: "u2", name: "Red Hawks" }];
    const filtered = markup({ units, initialUnit: "u1" });
    expect(filtered).toContain("Pathfinder-a");
    expect(filtered).not.toContain("Pathfinder-b");
    expect(filtered).not.toContain("Pathfinder-c");
    const none = markup({ units, initialUnit: "none" });
    expect(none).toContain("Pathfinder-c");
    expect(none).not.toContain("Pathfinder-a");
  });
});
