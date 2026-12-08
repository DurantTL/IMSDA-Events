import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSearchDestinations, searchDestinations, type DestinationSearchContext } from "@/components/destination-search-model";
import { staffPageTitles } from "@/components/staff-navigation";
import { clubOptionalFeatureDefinitions } from "@/modules/club-features/domain";

// The approved word list (SITE-RULES B30): four names, labels only.
const read = (path: string) => readFileSync(path, "utf8");

describe("approved word list (B30)", () => {
  it("calls the event attendee page Attendees", () => {
    expect(staffPageTitles.attendeeList).toBe("Attendees");
    expect(read("components/route-mapping.ts")).not.toContain('"Attendee list"');
  });

  it("calls the admin staff area Staff and access", () => {
    expect(read("components/system-navigation.ts")).toContain('label: "Staff and access"');
    expect(read("app/(workspace)/admin/people/page.tsx")).toContain('title: "Staff and access"');
  });

  it("calls a club's money page Club money", () => {
    expect(clubOptionalFeatureDefinitions["club-ledger"].title).toBe("Club money");
    expect(read("app/(public)/account/(portal)/clubs/[organizationId]/ledger/page.tsx")).toContain('title: "Club money"');
  });

  it("calls the monthly report Monthly Records on the public Club forms page", () => {
    expect(read("modules/club-forms/public-index-domain.ts")).toContain('name: "Monthly Records"');
  });

  it("still finds each renamed page by its old wording", () => {
    const admin: DestinationSearchContext = {
      isSystemAdmin: true,
      selectedEventId: "evt_synthetic",
      permissions: ["VIEW_EVENT", "VIEW_SENSITIVE_DATA", "MANAGE_REGISTRATION"],
      clubOversight: true,
      clubEvent: false,
      clubFormsAccess: false,
    };
    const destinations = buildSearchDestinations(admin);
    const pathsFor = (query: string) => searchDestinations(destinations, query).map((result) => result.href.split(/[?#]/)[0]);
    for (const query of ["attendee list", "attendees"]) expect(pathsFor(query), query).toContain("/people/attendees");
    for (const query of ["people", "people and access", "people & access"]) expect(pathsFor(query), query).toContain("/admin/people");
    for (const query of ["monthly report", "monthly reports"]) expect(pathsFor(query), query).toContain("/admin/clubs/summary");
  });

  // "Club money" is a club-side page, not in the staff destination list, so its old words have no search to guard.
  it("leaves no old name in text people see", () => {
    const old = /Club ledger|People (?:&|and) access|Attendee list|Monthly Report/;
    // Template data keeps its stored name (SITE-RULES B30); the search model keeps the old words as keywords.
    const allowed = new Set(["modules/information-forms/adventurer-templates.ts", "components/destination-search-model.ts"]);
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name)) files.push(path);
      }
    };
    for (const root of ["app", "components", "modules"]) walk(root);
    const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    const found = files.filter((file) => !allowed.has(file) && old.test(stripComments(read(file))));
    expect(found).toEqual([]);
  });
});
