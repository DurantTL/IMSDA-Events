import { describe, expect, it } from "vitest";
import {
  CLUB_MEMBER_PHOTO_CONSENT_TEXT,
  CLUB_MEMBER_PHOTO_CONSENT_VERSION,
  addedByLabel,
  canRosterMemberHavePhoto,
  consentTextIsPlaceholder,
  memberPhotoUrl,
} from "@/modules/profile-photos/member-photo-domain";

describe("adult-only photo rule (#1640)", () => {
  it("allows adult and staff rows", () => {
    expect(canRosterMemberHavePhoto({ attendeeType: "ADULT" })).toBe(true);
    expect(canRosterMemberHavePhoto({ attendeeType: "STAFF", reportedAge: 42 })).toBe(true);
  });

  it("never allows youth or underage rows", () => {
    expect(canRosterMemberHavePhoto({ attendeeType: "YOUTH" })).toBe(false);
    expect(canRosterMemberHavePhoto({ attendeeType: "UNDERAGE" })).toBe(false);
    expect(canRosterMemberHavePhoto({ attendeeType: "" })).toBe(false);
  });

  it("refuses a row typed as an adult whose reported age is under 18", () => {
    expect(canRosterMemberHavePhoto({ attendeeType: "ADULT", reportedAge: 15 })).toBe(false);
    expect(canRosterMemberHavePhoto({ attendeeType: "STAFF", reportedAge: 17 })).toBe(false);
    expect(canRosterMemberHavePhoto({ attendeeType: "ADULT", reportedAge: 18 })).toBe(true);
  });
});

describe("director consent wording (#1640)", () => {
  it("comes from one constant and is a placeholder until approved", () => {
    expect(CLUB_MEMBER_PHOTO_CONSENT_TEXT.length).toBeGreaterThan(0);
    expect(consentTextIsPlaceholder()).toBe(true);
    expect(CLUB_MEMBER_PHOTO_CONSENT_VERSION).toMatch(/^placeholder/);
  });

  it("labels a director-added photo", () => {
    expect(addedByLabel("Pat Example")).toBe("Added by Pat Example");
    expect(addedByLabel("  ")).toBe("Added by a club director");
    expect(addedByLabel(null)).toBe("Added by a club director");
  });

  it("builds a signed-in route URL, never a public file path", () => {
    expect(memberPhotoUrl({ kind: "roster", id: "m 1" }, 5)).toBe("/api/member-photos/roster/m%201?size=thumb&v=5");
    expect(memberPhotoUrl({ kind: "account", id: "a1" }, 7, "full")).toBe("/api/member-photos/account/a1?size=full&v=7");
  });
});
