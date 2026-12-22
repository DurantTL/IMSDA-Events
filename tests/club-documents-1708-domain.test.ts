import { describe, expect, it } from "vitest";
import { FORM_UPLOAD_ALLOWED_TYPES, FORM_UPLOAD_MAX_BYTES } from "@/modules/form-uploads/policy";
import {
  CLUB_DOCUMENTS_TOTAL_MAX_BYTES,
  CLUB_DOCUMENT_ACCEPT,
  CLUB_DOCUMENT_MAX_BYTES,
  CLUB_DOCUMENTS_WARNING,
  canManageClubDocuments,
  exceedsClubDocumentsTotal,
  formatDocumentSize,
} from "@/modules/club-documents/domain";
import { CLUB_OPTIONAL_FEATURE_KEYS, clubOptionalFeatureDefinitions, clubSwitchLines } from "@/modules/club-features/domain";
import { clubToolPaths, clubToolRoleAllows } from "@/modules/club-features/tools";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

describe("club documents rules", () => {
  it("uses the form uploads' own types and per-file limit", () => {
    expect(CLUB_DOCUMENT_MAX_BYTES).toBe(FORM_UPLOAD_MAX_BYTES);
    expect(CLUB_DOCUMENT_ACCEPT.split(",")).toEqual([...FORM_UPLOAD_ALLOWED_TYPES]);
    expect(CLUB_DOCUMENT_ACCEPT).not.toMatch(/svg|html|word/);
  });

  it("is for the director and deputy only", () => {
    expect(canManageClubDocuments(clubCapabilities("DIRECTOR"))).toBe(true);
    expect(canManageClubDocuments(clubCapabilities("DEPUTY"))).toBe(true);
    expect(canManageClubDocuments(clubCapabilities("REGISTRAR"))).toBe(false);
    expect(canManageClubDocuments(clubCapabilities("REPORTER"))).toBe(false);
  });

  it("checks the club total including the new file", () => {
    expect(exceedsClubDocumentsTotal(0, CLUB_DOCUMENT_MAX_BYTES)).toBe(false);
    expect(exceedsClubDocumentsTotal(CLUB_DOCUMENTS_TOTAL_MAX_BYTES - 5, 5)).toBe(false);
    expect(exceedsClubDocumentsTotal(CLUB_DOCUMENTS_TOTAL_MAX_BYTES - 5, 6)).toBe(true);
  });

  it("formats sizes in plain words", () => {
    expect(formatDocumentSize(1)).toBe("1 byte");
    expect(formatDocumentSize(12)).toBe("12 bytes");
    expect(formatDocumentSize(310 * 1024)).toBe("310 KB");
    expect(formatDocumentSize(2.44 * 1024 * 1024)).toBe("2.4 MB");
    expect(formatDocumentSize(100 * 1024 * 1024)).toBe("100 MB");
  });

  it("warns against medical and children's records", () => {
    expect(CLUB_DOCUMENTS_WARNING).toMatch(/medical or children's records/);
  });
});

describe("the club-documents feature", () => {
  it("is in the optional feature list, described, with a page on the Club tools tab for the director and deputy", () => {
    expect(CLUB_OPTIONAL_FEATURE_KEYS).toContain("club-documents");
    expect(clubSwitchLines["club-documents"]).toBeTruthy();
    expect(clubOptionalFeatureDefinitions["club-documents"].description).toMatch(/medical or children's records/);
    expect(clubToolPaths["club-documents"]).toBe("documents");
    expect(clubToolRoleAllows("club-documents", clubCapabilities("DIRECTOR"))).toBe(true);
    expect(clubToolRoleAllows("club-documents", clubCapabilities("REGISTRAR"))).toBe(false);
  });
});
