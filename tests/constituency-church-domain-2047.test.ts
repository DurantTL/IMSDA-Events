import { describe, expect, it } from "vitest";
import {
  allotmentSentence,
  allotmentStatus,
  allowedDecisions,
  churchLinkSchema,
  churchSetupSchema,
  churchSubmissionSchema,
  decisionProblem,
  findListMatches,
  regularAllotment,
  regularCountForChurch,
  reviewDecisionSchema,
  type ListedDelegate,
} from "@/modules/constituency-session/church-domain";

/** Church submission rules (#2047, slice 4). Synthetic names only. */

const listed = (over: Partial<ListedDelegate> & { id: string }): ListedDelegate => ({ firstName: "Avery", lastName: "Sample", churchName: "Maple Grove", delegateType: "REGULAR", email: null, ...over });

describe("regularAllotment: 1 for the church, plus 1 per 25 members or major fraction", () => {
  it.each([
    [0, 1],
    [1, 1],
    [12, 1],
    [13, 2],
    [24, 2],
    [25, 2],
    [37, 2],
    [38, 3],
    [50, 3],
    [62, 3],
    [63, 4],
    [100, 5],
    [300, 13],
  ])("%i members get %i regular delegates", (members, expected) => {
    expect(regularAllotment(members)).toBe(expected);
  });

  it("is unknown, not guessed, when the number of members is missing or not a count", () => {
    expect(regularAllotment(null)).toBeNull();
    expect(regularAllotment(-1)).toBeNull();
    expect(regularAllotment(12.5)).toBeNull();
  });
});

describe("the over-allotment warning", () => {
  it("is over only when more regular delegates are named than the allotment", () => {
    expect(allotmentStatus(30, 2)).toEqual({ allotted: 2, regular: 2, over: false, room: 0 });
    expect(allotmentStatus(30, 3)).toEqual({ allotted: 2, regular: 3, over: true, room: 0 });
    expect(allotmentStatus(30, 1)).toEqual({ allotted: 2, regular: 1, over: false, room: 1 });
  });

  it("never warns when the number of members is not on file", () => {
    expect(allotmentStatus(null, 9)).toEqual({ allotted: null, regular: 9, over: false, room: 0 });
    expect(allotmentSentence(allotmentStatus(null, 9))).toContain("not on file");
  });

  it("says in words how many are over", () => {
    expect(allotmentSentence(allotmentStatus(30, 3))).toBe("Allotment: 2 regular delegates. 3 regular delegates are named. That is 1 more than the allotment.");
    expect(allotmentSentence(allotmentStatus(30, 2))).toContain("The allotment is full.");
    expect(allotmentSentence(allotmentStatus(30, 1))).toContain("1 more fits.");
  });
});

describe("what a church may send", () => {
  it("takes a regular delegate or an alternate, and tidies the text", () => {
    expect(churchSubmissionSchema.parse({ firstName: "  Avery ", lastName: "Sample", delegateType: "REGULAR", email: " Avery@Example.TEST " })).toEqual({ firstName: "Avery", lastName: "Sample", delegateType: "REGULAR", email: "avery@example.test" });
    expect(churchSubmissionSchema.parse({ firstName: "Blake", lastName: "Sample", delegateType: "ALTERNATE" }).email).toBe("");
  });

  it("refuses at-large and observer: those come only from the secretary's list", () => {
    for (const delegateType of ["AT_LARGE", "OBSERVER"]) {
      expect(churchSubmissionSchema.safeParse({ firstName: "A", lastName: "B", delegateType }).success).toBe(false);
    }
  });

  it("refuses unknown fields, a missing name, a bad email and a spreadsheet formula", () => {
    expect(churchSubmissionSchema.safeParse({ firstName: "A", lastName: "B", delegateType: "REGULAR", churchName: "Elsewhere" }).success).toBe(false);
    expect(churchSubmissionSchema.safeParse({ firstName: "", lastName: "B", delegateType: "REGULAR" }).success).toBe(false);
    expect(churchSubmissionSchema.safeParse({ firstName: "A", lastName: "B", delegateType: "REGULAR", email: "not-an-email" }).success).toBe(false);
    expect(churchSubmissionSchema.safeParse({ firstName: "=cmd", lastName: "B", delegateType: "REGULAR" }).success).toBe(false);
  });

  it("reads the number of members as a whole number or blank", () => {
    expect(churchSetupSchema.parse({ churchName: "Maple Grove", memberCount: "120" }).memberCount).toBe(120);
    expect(churchSetupSchema.parse({ churchName: "Maple Grove", memberCount: "" }).memberCount).toBeNull();
    expect(churchSetupSchema.parse({ churchName: "Maple Grove" }).memberCount).toBeNull();
    for (const memberCount of ["-1", "12.5", "abc", 1_000_000, -5]) {
      expect(churchSetupSchema.safeParse({ churchName: "Maple Grove", memberCount }).success).toBe(false);
    }
  });

  it("limits the link actions and review decisions to the known ones", () => {
    expect(churchLinkSchema.safeParse({ churchName: "Maple Grove", action: "ISSUE" }).success).toBe(true);
    expect(churchLinkSchema.safeParse({ churchName: "Maple Grove", action: "SHARE" }).success).toBe(false);
    expect(reviewDecisionSchema.safeParse({ decision: "MERGE" }).success).toBe(false);
  });
});

describe("a match for review", () => {
  const person = { firstName: "Avery", lastName: "Sample", churchName: "Maple Grove", delegateType: "REGULAR" as const, email: "avery@example.test" };

  it("matches on the same email, wherever the name is spelled differently", () => {
    const matches = findListMatches({ ...person, firstName: "Av" }, [listed({ id: "d-1", email: "AVERY@example.test" })]);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ delegateId: "d-1", reason: "Same email address." });
  });

  it("matches on the same name at the same church, whatever the case or spacing", () => {
    const matches = findListMatches({ ...person, email: null }, [listed({ id: "d-2", firstName: "AVERY ", churchName: "maple  grove" })]);
    expect(matches.map((match) => match.reason)).toEqual(["Same name at the same church."]);
  });

  it("does not match the same name at another church, or a different person", () => {
    expect(findListMatches(person, [listed({ id: "d-3", churchName: "Elm Street", email: null })])).toEqual([]);
    expect(findListMatches(person, [listed({ id: "d-4", firstName: "Blake", email: "blake@example.test" })])).toEqual([]);
  });

  it("says when the list gives a different role", () => {
    const [match] = findListMatches(person, [listed({ id: "d-5", delegateType: "AT_LARGE" })]);
    expect(match.sameType).toBe(false);
    expect(match.typeLabel).toBe("Delegate at large");
  });

  it("offers all four decisions with a match and only add or decline without one", () => {
    expect(allowedDecisions(1)).toEqual(["KEEP_LIST_ROW", "UPDATE_LIST_ROW", "ADD_NEW", "DECLINE"]);
    expect(allowedDecisions(0)).toEqual(["ADD_NEW", "DECLINE"]);
  });

  it("refuses a same-person decision with no match, or naming a delegate that is not a match", () => {
    const matches = findListMatches(person, [listed({ id: "d-1", email: "avery@example.test" })]);
    expect(decisionProblem({ decision: "KEEP_LIST_ROW", matchedDelegateId: "d-1" }, [])).toMatch(/does not match anyone/);
    expect(decisionProblem({ decision: "UPDATE_LIST_ROW", matchedDelegateId: null }, matches)).toMatch(/Choose which delegate/);
    expect(decisionProblem({ decision: "UPDATE_LIST_ROW", matchedDelegateId: "someone-else" }, matches)).toMatch(/Choose which delegate/);
    expect(decisionProblem({ decision: "UPDATE_LIST_ROW", matchedDelegateId: "d-1" }, matches)).toBeNull();
    expect(decisionProblem({ decision: "ADD_NEW", matchedDelegateId: null }, matches)).toBeNull();
    expect(decisionProblem({ decision: "DECLINE", matchedDelegateId: null }, [])).toBeNull();
  });
});

describe("counting a church's regular delegates", () => {
  it("counts the list and what is waiting, for that church only", () => {
    const count = regularCountForChurch(
      "Maple Grove",
      [{ churchName: "maple grove", delegateType: "REGULAR" }, { churchName: "Maple Grove", delegateType: "ALTERNATE" }, { churchName: "Elm Street", delegateType: "REGULAR" }],
      [{ churchName: "Maple Grove", delegateType: "REGULAR" }, { churchName: "Maple Grove", delegateType: "ALTERNATE" }],
    );
    expect(count).toBe(2);
  });
});
