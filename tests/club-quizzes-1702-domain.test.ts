import { describe, expect, it } from "vitest";
import {
  canManageClubQuizzes,
  friendlyRequestError,
  formatClock,
  normalizeQuizPrompt,
  normalizeQuizText,
  scoreQuiz,
  secondsLeft,
  timeLimitLabel,
} from "@/modules/club-quizzes/domain";
import { clubQuizPracticeSchema, clubQuizReplaceSchema, clubQuizSaveSchema } from "@/modules/club-quizzes/schemas";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

/** Club quizzes (#1702), pure rules: who manages, scoring, the time limit and what a saved quiz may hold. Synthetic data only. */

const questions = [{ choiceCount: 3, correctIndex: 0 }, { choiceCount: 4, correctIndex: 2 }, { choiceCount: 2, correctIndex: 1 }];

describe("who manages quizzes", () => {
  it("is the director and deputy only", () => {
    expect(canManageClubQuizzes(clubCapabilities("DIRECTOR"))).toBe(true);
    expect(canManageClubQuizzes(clubCapabilities("DEPUTY"))).toBe(true);
    expect(canManageClubQuizzes(clubCapabilities("REGISTRAR"))).toBe(false);
    expect(canManageClubQuizzes(clubCapabilities("REPORTER"))).toBe(false);
  });
});

describe("scoring a practice run", () => {
  it("counts right answers and rounds the percent", () => {
    const score = scoreQuiz(questions, [0, 2, 0])!;
    expect(score).toMatchObject({ correct: 2, total: 3, percent: 67 });
    expect(score.results.map((result) => result.correct)).toEqual([true, true, false]);
    expect(score.results[2]).toEqual({ chosenIndex: 0, correctIndex: 1, correct: false });
  });

  it("counts a blank as not right and keeps it blank in the result", () => {
    const score = scoreQuiz(questions, [null, null, null])!;
    expect(score).toMatchObject({ correct: 0, total: 3, percent: 0 });
    expect(score.results.every((result) => result.chosenIndex === null && !result.correct)).toBe(true);
  });

  it("scores a perfect run as 100", () => {
    expect(scoreQuiz(questions, [0, 2, 1])).toMatchObject({ correct: 3, percent: 100 });
  });

  it.each([
    ["too few answers", [0, 1]],
    ["too many answers", [0, 1, 1, 0]],
    ["a pick past the last choice", [0, 4, 1]],
    ["a negative pick", [-1, 2, 1]],
    ["a fractional pick", [0.5, 2, 1]],
  ])("refuses %s", (_label, answers) => {
    expect(scoreQuiz(questions, answers)).toBeNull();
  });

  it("refuses a quiz with no questions", () => {
    expect(scoreQuiz([], [])).toBeNull();
  });
});

describe("the time limit", () => {
  it("counts down in whole seconds and stops at zero", () => {
    expect(secondsLeft(2, 0, 0)).toBe(120);
    expect(secondsLeft(2, 0, 500)).toBe(120);
    expect(secondsLeft(2, 0, 61_000)).toBe(59);
    expect(secondsLeft(2, 0, 120_000)).toBe(0);
    expect(secondsLeft(2, 0, 999_999)).toBe(0);
  });

  it("formats the clock and the label", () => {
    expect(formatClock(245)).toBe("4:05");
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(-3)).toBe("0:00");
    expect(timeLimitLabel(null)).toBe("No time limit");
    expect(timeLimitLabel(1)).toBe("1 minute");
    expect(timeLimitLabel(15)).toBe("15 minutes");
  });
});

describe("text cleanup", () => {
  it("collapses spaces and keeps paragraphs in a question", () => {
    expect(normalizeQuizText("  Two   words \n here ")).toBe("Two words here");
    expect(normalizeQuizPrompt("  Line  one \r\n\r\n\r\n\r\nLine\ttwo ")).toBe("Line one\n\nLine two");
  });
});

const V = "2026-11-12T12:00:00.000Z";
const valid = {
  title: "  Synthetic   quiz ",
  timeLimitMinutes: 10,
  questions: [{ prompt: "Synthetic question?", choices: ["One", " Two ", "Three"], correctIndex: 1 }],
};

describe("what a saved quiz may hold", () => {
  it("accepts a quiz and trims its text", () => {
    const parsed = clubQuizSaveSchema.parse(valid);
    expect(parsed.title).toBe("Synthetic quiz");
    expect(parsed.questions[0]!.choices).toEqual(["One", "Two", "Three"]);
  });

  it("accepts no time limit", () => {
    expect(clubQuizSaveSchema.parse({ ...valid, timeLimitMinutes: null }).timeLimitMinutes).toBeNull();
  });

  const q = valid.questions[0]!;
  it.each([
    ["no title", { ...valid, title: "  " }],
    ["a title over 80 characters", { ...valid, title: "x".repeat(81) }],
    ["a title with a control character", { ...valid, title: "Qu\u0001iz" }],
    ["a time limit of zero", { ...valid, timeLimitMinutes: 0 }],
    ["a time limit over 180", { ...valid, timeLimitMinutes: 181 }],
    ["a fractional time limit", { ...valid, timeLimitMinutes: 1.5 }],
    ["a time limit as text", { ...valid, timeLimitMinutes: "10" }],
    ["no questions", { ...valid, questions: [] }],
    ["over 100 questions", { ...valid, questions: Array.from({ length: 101 }, () => q) }],
    ["a blank question", { ...valid, questions: [{ ...q, prompt: "  " }] }],
    ["a question over 500 characters", { ...valid, questions: [{ ...q, prompt: "x".repeat(501) }] }],
    ["one choice", { ...valid, questions: [{ ...q, choices: ["Only"], correctIndex: 0 }] }],
    ["seven choices", { ...valid, questions: [{ ...q, choices: ["a", "b", "c", "d", "e", "f", "g"] }] }],
    ["a blank choice", { ...valid, questions: [{ ...q, choices: ["One", " "] }] }],
    ["a choice over 200 characters", { ...valid, questions: [{ ...q, choices: ["One", "x".repeat(201)] }] }],
    ["a right answer past the last choice", { ...valid, questions: [{ ...q, correctIndex: 3 }] }],
    ["a negative right answer", { ...valid, questions: [{ ...q, correctIndex: -1 }] }],
    ["no right answer", { ...valid, questions: [{ prompt: q.prompt, choices: q.choices }] }],
    ["an extra field on the quiz", { ...valid, shareLink: true }],
    ["an extra field on a question", { ...valid, questions: [{ ...q, imageUrl: "https://example.test/a.png" }] }],
  ])("refuses %s", (_label, body) => {
    expect(clubQuizSaveSchema.safeParse(body).success).toBe(false);
  });
});

describe("what a practice run sends", () => {
  it("accepts picks and blanks", () => {
    expect(clubQuizPracticeSchema.parse({ answers: [0, null, 5], version: V }).answers).toEqual([0, null, 5]);
  });

  it.each([
    ["no answers", { answers: [], version: V }],
    ["no version", { answers: [0] }],
    ["a pick of 6", { answers: [6], version: V }],
    ["a text pick", { answers: ["1"], version: V }],
    ["a name", { answers: [0], version: V, name: "Someone" }],
    ["a score from the browser", { answers: [0], version: V, score: 100 }],
  ])("refuses %s", (_label, body) => {
    expect(clubQuizPracticeSchema.safeParse(body).success).toBe(false);
  });
});

describe("replacing a quiz needs its version", () => {
  it("accepts the quiz with a version and refuses one without or with a bad one", () => {
    expect(clubQuizReplaceSchema.safeParse({ ...valid, version: V }).success).toBe(true);
    expect(clubQuizReplaceSchema.safeParse(valid).success).toBe(false);
    expect(clubQuizReplaceSchema.safeParse({ ...valid, version: "yesterday" }).success).toBe(false);
  });
});

describe("request errors in plain words", () => {
  it("never shows the browser's own text for an unreachable server", () => {
    expect(friendlyRequestError(new TypeError("Failed to fetch"), "x")).toBe("Couldn't reach the server. Check your connection and try again.");
    expect(friendlyRequestError(new Error("Someone else changed this quiz."), "x")).toBe("Someone else changed this quiz.");
    expect(friendlyRequestError("odd", "fallback")).toBe("fallback");
  });
});
