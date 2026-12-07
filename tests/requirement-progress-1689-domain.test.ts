import { describe, expect, it } from "vitest";
import { CLUB_OPTIONAL_FEATURE_KEYS, clubOptionalFeatureDefinitions } from "@/modules/club-features/domain";
import {
  REQUIREMENT_NOTE_MAX,
  REQUIREMENT_TRACKING_FEATURE_KEY,
  SIGN_OFF_CHILD_MESSAGE,
  SIGN_OFF_HOUSEHOLD_MESSAGE,
  SIGN_OFF_OWN_MESSAGE,
  completionBeforeTicks,
  lastTickDate,
  percentComplete,
  requirementKeyFor,
  requirementTickProblem,
  signOffConflict,
  type SignOffFacts,
} from "@/modules/requirement-progress/domain";

/** Requirement tracking (#1689), pure rules. Synthetic data only. */

describe("the club switch", () => {
  it("is a declared optional feature, so it is off until a club turns it on", () => {
    expect(CLUB_OPTIONAL_FEATURE_KEYS).toContain(REQUIREMENT_TRACKING_FEATURE_KEY);
    expect(clubOptionalFeatureDefinitions[REQUIREMENT_TRACKING_FEATURE_KEY].title).toBe("Requirement tracking");
  });
});

describe("requirement keys", () => {
  it("is the number for an honor, and the section plus the number when there is a section", () => {
    expect(requirementKeyFor({ section: "", number: 4 })).toBe("4");
    expect(requirementKeyFor({ section: "Spiritual", number: 2 })).toBe("Spiritual#2");
  });
});

describe("a tick's date and note", () => {
  it("accepts a real day that is today or earlier", () => {
    expect(requirementTickProblem({ completedOn: "2026-12-07", note: "" }, "2026-12-07")).toBeNull();
    expect(requirementTickProblem({ completedOn: "2026-11-01", note: "Done at camp" }, "2026-12-07")).toBeNull();
  });

  it("refuses a missing, impossible or future date and a long note", () => {
    expect(requirementTickProblem({ completedOn: "", note: "" }, "2026-12-07")).toMatch(/real date/);
    expect(requirementTickProblem({ completedOn: "2026-02-30", note: "" }, "2026-12-07")).toMatch(/real date/);
    expect(requirementTickProblem({ completedOn: "2026-12-08", note: "" }, "2026-12-07")).toMatch(/future/);
    expect(requirementTickProblem({ completedOn: "2026-12-01", note: "x".repeat(REQUIREMENT_NOTE_MAX + 1) }, "2026-12-07")).toMatch(/note/);
  });
});

describe("percent complete", () => {
  it("rounds to a whole number and is 0 with nothing to do", () => {
    expect(percentComplete(0, 0)).toBe(0);
    expect(percentComplete(1, 3)).toBe(33);
    expect(percentComplete(2, 3)).toBe(67);
    expect(percentComplete(5, 5)).toBe(100);
  });
});

describe("the date offered for Mark honor complete", () => {
  it("is the latest tick", () => {
    expect(lastTickDate(["2026-10-01", "2026-12-02", "2026-11-15"])).toBe("2026-12-02");
    expect(lastTickDate([])).toBeNull();
    expect(completionBeforeTicks("2026-11-01", ["2026-11-15", "2026-10-01"])).toBe("2026-11-15");
    expect(completionBeforeTicks("2026-11-15", ["2026-11-15"])).toBeNull();
    expect(completionBeforeTicks("2026-11-15", [])).toBeNull();
  });
});

describe("nobody signs off their own or their own child's work", () => {
  const base: SignOffFacts = {
    signerPersonIds: ["person-leader"],
    signerEmail: "leader@example.test",
    member: { personId: "person-kid", attendeeType: "YOUTH", ownEmails: [], contactEmails: [], householdPersonIds: [], guardianPersonIds: [] },
  };

  it("allows another leader to sign off an unrelated member", () => {
    expect(signOffConflict(base)).toBeNull();
  });

  it("refuses the leader's own requirements, by linked person or by email", () => {
    expect(signOffConflict({ ...base, member: { ...base.member, personId: "person-leader", attendeeType: "ADULT" } })).toBe(SIGN_OFF_OWN_MESSAGE);
    expect(signOffConflict({ ...base, member: { ...base.member, ownEmails: ["leader@example.test"] } })).toBe(SIGN_OFF_OWN_MESSAGE);
  });

  it("refuses a child who shares the signer's household, or whose parent email is the signer's", () => {
    expect(signOffConflict({ ...base, member: { ...base.member, householdPersonIds: ["person-leader", "person-other"] } })).toBe(SIGN_OFF_HOUSEHOLD_MESSAGE);
    expect(signOffConflict({ ...base, member: { ...base.member, guardianPersonIds: ["person-leader"] } })).toBe(SIGN_OFF_CHILD_MESSAGE);
    expect(signOffConflict({ ...base, member: { ...base.member, contactEmails: ["leader@example.test"] } })).toBe(SIGN_OFF_CHILD_MESSAGE);
  });

  it("does not treat an adult housemate as a child", () => {
    expect(signOffConflict({ ...base, member: { ...base.member, attendeeType: "ADULT", householdPersonIds: ["person-leader"] } })).toBeNull();
  });

  it("allows a staff login with no linked person or email", () => {
    expect(signOffConflict({ ...base, signerPersonIds: [], signerEmail: null })).toBeNull();
  });
});
