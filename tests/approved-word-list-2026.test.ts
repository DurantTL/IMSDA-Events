import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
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

  it("keeps the old wording as a search keyword for Attendees", () => {
    expect(read("components/destination-search-model.ts")).toContain('"/people/attendees": ["attendee list", "attendees"');
  });
});
