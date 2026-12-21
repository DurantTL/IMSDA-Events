import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ prisma: {} as Record<string, unknown>, audit: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => state.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: state.audit }));
vi.mock("next/navigation", () => ({ usePathname: () => "/information-forms/responses", useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }) }));

import { InformationFormResponsesView } from "@/components/information-form-responses-view";
import { parseInformationFormDefinition } from "@/modules/information-forms/definition";
import { answersMatchSearch, parseResponseFilters, responseDateBounds, responsesHref, summarizeResponses } from "@/modules/information-forms/response-filters";
import { MAX_EXPORT_ROWS, buildInformationFormMembersCsv, buildInformationFormResponsesCsv, getInformationFormResponse, listInformationFormResponses, resolveResponseSelection, summarizeInformationFormResponses } from "@/modules/information-forms/responses";

const target = { scope: "EVENT", eventId: "event-1" } as const;

function definition(fields: Array<Record<string, unknown>>) {
  return parseInformationFormDefinition({
    title: "Survey", description: "", confirmationMessage: "Thank you.",
    sections: [{ id: "section_one", title: "Survey", description: "", fields: fields.map((field, index) => ({ id: `field_${index}`, helpText: "", scope: "REGISTRATION", required: false, options: [], ...field })) }],
  });
}

const rating = { key: "overall", label: "Overall rating", type: "SELECT", options: ["Good", "Fair", "Poor"] };
const comment = { key: "comment", label: "Comments", type: "LONG_TEXT" };

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

describe("response filters (#2219)", () => {
  it("reads a search and dates from the address, ignoring anything that is not a date", () => {
    expect(parseResponseFilters({ q: "  parking  ", from: "2026-10-01", to: "2026-10-31" })).toEqual({ q: "parking", from: "2026-10-01", to: "2026-10-31" });
    expect(parseResponseFilters({ from: "2026-13-40", to: "soon" })).toEqual({ q: "", from: "", to: "" });
    // A reversed range is put the right way round.
    expect(parseResponseFilters({ from: "2026-10-31", to: "2026-10-01" })).toEqual({ q: "", from: "2026-10-01", to: "2026-10-31" });
    expect(parseResponseFilters({ q: "x".repeat(200) }).q).toHaveLength(80);
  });

  it("turns calendar days into conference-time bounds, the end day included", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-20T12:00:00Z"));
    const bounds = responseDateBounds({ from: "2026-10-01", to: "2026-10-31" });
    // Central daylight time (UTC-5) in October: midnight on the 1st, and midnight on Nov 1 (still daylight until Nov 1 2am).
    expect(bounds.gte?.toISOString()).toBe("2026-10-01T05:00:00.000Z");
    expect(bounds.lt?.toISOString()).toBe("2026-11-01T05:00:00.000Z");
    expect(responseDateBounds({ from: "", to: "" })).toEqual({});
  });

  it("matches answer text, case-blind, across lists and groups, and never a question key", () => {
    expect(answersMatchSearch({ comment: "Loved the PARKING team" }, "parking")).toBe(true);
    expect(answersMatchSearch({ tags: ["Food", "Music"] }, "music")).toBe(true);
    expect(answersMatchSearch({ address: { city: "Sampletown" } }, "sample")).toBe(true);
    expect(answersMatchSearch({ comment: "fine" }, "comment")).toBe(false);
    expect(answersMatchSearch({ comment: "fine" }, "")).toBe(true);
    // Every word must be found, in any order and in any answer.
    expect(answersMatchSearch({ comment: "Parking was hard", tags: ["Food"] }, "hard   parking")).toBe(true);
    expect(answersMatchSearch({ comment: "Parking was hard", tags: ["Food"] }, "parking food")).toBe(true);
    expect(answersMatchSearch({ comment: "Parking was hard" }, "parking easy")).toBe(false);
  });

  it("builds addresses that keep the filters, view and response", () => {
    const filters = { q: "park ing", from: "2026-10-01", to: "" };
    expect(responsesHref("/r?event=e1&form=f1", filters, { view: "summary", response: "r2" })).toBe("/r?event=e1&form=f1&q=park+ing&from=2026-10-01&view=summary&response=r2");
    expect(responsesHref("/r", { q: "", from: "", to: "" }, { view: "table" })).toBe("/r");
  });
});

describe("summary (#2219)", () => {
  const rows = [
    { submittedAt: new Date("2026-10-03T00:00:00Z"), answers: [{ key: "overall", label: "Overall rating", type: "SELECT", value: "Good" }, { key: "tags", label: "What worked", type: "MULTISELECT", value: ["Food", "Music"] }, { key: "comment", label: "Comments", type: "LONG_TEXT", value: "Great weekend" }, { key: "agree", label: "Agree", type: "CHECKBOX", value: true }] },
    { submittedAt: new Date("2026-10-02T00:00:00Z"), answers: [{ key: "overall", label: "Overall rating", type: "SELECT", value: "Good" }, { key: "tags", label: "What worked", type: "MULTISELECT", value: ["Food"] }, { key: "agree", label: "Agree", type: "CHECKBOX", value: false }] },
    // An older version's label and an option that no longer exists are still grouped by key.
    { submittedAt: new Date("2026-10-01T00:00:00Z"), answers: [{ key: "overall", label: "Old rating label", type: "SELECT", value: "Excellent" }, { key: "comment", label: "Old comments", type: "LONG_TEXT", value: "Okay" }] },
  ];

  it("counts answered, counts and percents per choice with unpicked choices at zero, and lists the latest text", () => {
    const summary = summarizeResponses(rows, new Map([["overall", ["Good", "Fair", "Poor"]], ["tags", ["Food", "Music"]]]));
    const byKey = Object.fromEntries(summary.map((question) => [question.key, question]));
    expect(byKey.overall).toMatchObject({ label: "Overall rating", answered: 3, kind: "choice" });
    expect(byKey.overall!.choices).toEqual([
      { value: "Good", count: 2, percent: 67 }, { value: "Fair", count: 0, percent: 0 }, { value: "Poor", count: 0, percent: 0 }, { value: "Excellent", count: 1, percent: 33 },
    ]);
    expect(byKey.tags).toMatchObject({ answered: 2, multiple: true });
    expect(byKey.tags!.choices).toEqual([{ value: "Food", count: 2, percent: 100 }, { value: "Music", count: 1, percent: 50 }]);
    expect(byKey.agree!.choices).toEqual([{ value: "Yes", count: 1, percent: 50 }, { value: "No", count: 1, percent: 50 }]);
    expect(byKey.comment).toMatchObject({ answered: 2, kind: "text", recent: ["Great weekend", "Okay"] });
  });

  it("keeps only the five latest text answers", () => {
    const many = Array.from({ length: 8 }, (_, index) => ({ submittedAt: new Date(2026, 9, 8 - index), answers: [{ key: "comment", label: "Comments", type: "LONG_TEXT", value: `Answer ${index}` }] }));
    expect(summarizeResponses(many)[0]!.recent).toEqual(["Answer 0", "Answer 1", "Answer 2", "Answer 3", "Answer 4"]);
  });
});

function installPrisma(overrides: Record<string, unknown> = {}) {
  const response = { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null), count: vi.fn().mockResolvedValue(0) };
  state.prisma = {
    informationForm: { findFirst: vi.fn().mockResolvedValue({ id: "form-1", name: "Survey", slug: "survey" }) },
    informationFormResponse: response,
    informationFormVersion: { findMany: vi.fn().mockResolvedValue([]) },
    informationFormSignatureEvidence: { findMany: vi.fn().mockResolvedValue([]) },
    ...overrides,
  };
  return response;
}

describe("filtered queries (#2219)", () => {
  it("keeps the form scoped and puts the dates in the query, so the page and its total agree", async () => {
    const response = installPrisma();
    await listInformationFormResponses(target, "form-1", { limit: 50, filters: { q: "", from: "2026-10-01", to: "2026-10-31" } });
    const where = { formId: "form-1", submittedAt: { gte: new Date("2026-10-01T05:00:00.000Z"), lt: new Date("2026-11-01T05:00:00.000Z") } };
    expect(response.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
    expect(response.count).toHaveBeenCalledWith({ where });
    expect((state.prisma.informationForm as { findFirst: ReturnType<typeof vi.fn> }).findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "form-1", scope: "EVENT", eventId: "event-1" } }));
  });

  const commentDefinition = () => (state.prisma.informationFormVersion as { findMany: ReturnType<typeof vi.fn> }).findMany.mockResolvedValue([{ id: "v1", definition: definition([comment]) }]);

  it("narrows by search to the matching ids, on the answers the page shows, and reads at most the export limit to do it", async () => {
    const response = installPrisma();
    commentDefinition();
    response.findMany.mockResolvedValueOnce([
      { id: "r1", versionId: "v1", answers: { comment: "Parking was hard" } },
      { id: "r2", versionId: "v1", answers: { comment: "Great food" } },
      // An answer to a key the version never asked is not shown, so it is not searched.
      { id: "r3", versionId: "v1", answers: { stray: "parking" } },
    ]).mockResolvedValue([]);
    const page = await listInformationFormResponses(target, "form-1", { limit: 50, filters: { q: "parking", from: "", to: "" } });
    expect(response.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: { formId: "form-1" }, take: MAX_EXPORT_ROWS + 1 }));
    expect(response.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { formId: "form-1", id: { in: ["r1"] } } }));
    expect(page.searchCapped).toBe(false);
    expect(page.allTotal).toBe(0);
  });

  it("matches every word of a multi-word search", async () => {
    const response = installPrisma();
    commentDefinition();
    response.findMany.mockResolvedValueOnce([
      { id: "r1", versionId: "v1", answers: { comment: "Parking was hard" } },
      { id: "r2", versionId: "v1", answers: { comment: "Parking was easy" } },
    ]).mockResolvedValue([]);
    await listInformationFormResponses(target, "form-1", { limit: 50, filters: { q: "hard parking", from: "", to: "" } });
    expect(response.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { formId: "form-1", id: { in: ["r1"] } } }));
  });

  it("says when a search stopped at the read limit, and runs the search once when a selection is passed on", async () => {
    const response = installPrisma();
    commentDefinition();
    const rows = Array.from({ length: MAX_EXPORT_ROWS + 1 }, (_, index) => ({ id: `r${index}`, versionId: "v1", answers: { comment: index === 0 ? "parking" : "other" } }));
    response.findMany.mockResolvedValueOnce(rows).mockResolvedValue([]);
    const selection = await resolveResponseSelection("form-1", { q: "parking", from: "", to: "" });
    expect(selection.searchCapped).toBe(true);
    expect(selection.where).toEqual({ formId: "form-1", id: { in: ["r0"] } });
    const page = await listInformationFormResponses(target, "form-1", { limit: 50, filters: { q: "parking", from: "", to: "" }, selection });
    expect(page.searchCapped).toBe(true);
    // One read of candidates (the selection), then the page itself: the search did not run again.
    expect(response.findMany).toHaveBeenCalledTimes(2);
  });

  it("refuses both CSV exports when a search was capped, telling staff to narrow the dates", async () => {
    const response = installPrisma();
    commentDefinition();
    response.count.mockResolvedValue(1);
    response.findMany.mockResolvedValueOnce(Array.from({ length: MAX_EXPORT_ROWS + 1 }, (_, index) => ({ id: `r${index}`, versionId: "v1", answers: { comment: "parking" } })));
    await expect(buildInformationFormResponsesCsv(target, "form-1", "user-1", { q: "parking", from: "", to: "" })).rejects.toMatchObject({ code: "EXPORT_TOO_LARGE", message: expect.stringContaining("Narrow the dates") });
    response.findMany.mockResolvedValueOnce(Array.from({ length: MAX_EXPORT_ROWS + 1 }, (_, index) => ({ id: `r${index}`, versionId: "v1", answers: { comment: "parking" } })));
    await expect(buildInformationFormMembersCsv(target, "form-1", "user-1", { q: "parking", from: "", to: "" })).rejects.toMatchObject({ code: "EXPORT_TOO_LARGE" });
    expect(state.audit).not.toHaveBeenCalled();
  });

  it("finds the neighbours in the filtered order and never leaves the form", async () => {
    const at = new Date("2026-10-02T00:00:00Z");
    const response = installPrisma();
    response.findFirst
      .mockResolvedValueOnce({ id: "r2", versionId: "v1", answers: {}, attendeeAccountId: null, submittedAt: at, version: { versionNumber: 1, definition: definition([comment]) } })
      .mockResolvedValueOnce({ id: "r3" })
      .mockResolvedValueOnce({ id: "r1" });
    const result = await getInformationFormResponse(target, "form-1", "r2", { neighbours: true, filters: { q: "", from: "2026-10-01", to: "" } });
    expect(result).toMatchObject({ id: "r2", previousId: "r3", nextId: "r1" });
    const [, newer, older] = response.findFirst.mock.calls.map((call) => call[0]);
    expect(newer.orderBy).toEqual([{ submittedAt: "asc" }, { id: "asc" }]);
    expect(older.orderBy).toEqual([{ submittedAt: "desc" }, { id: "desc" }]);
    expect(JSON.stringify(newer.where)).toContain('"formId":"form-1"');
  });

  it("still answers another form's response as not found, with neighbours asked for", async () => {
    installPrisma();
    await expect(getInformationFormResponse(target, "form-1", "other", { neighbours: true })).rejects.toMatchObject({ code: "RESPONSE_NOT_FOUND" });
  });

  it("summarizes the filtered set, groups old versions by key and says when it stopped at the limit", async () => {
    const response = installPrisma();
    response.count.mockResolvedValue(MAX_EXPORT_ROWS + 5);
    response.findMany.mockResolvedValue([
      { versionId: "v2", answers: { overall: "Good" }, submittedAt: new Date("2026-10-02T00:00:00Z") },
      { versionId: "v1", answers: { overall: "Poor", dropped: "kept" }, submittedAt: new Date("2026-10-01T00:00:00Z") },
    ]);
    (state.prisma.informationFormVersion as { findMany: ReturnType<typeof vi.fn> }).findMany.mockResolvedValue([
      { id: "v2", definition: definition([rating]) },
      { id: "v1", definition: definition([{ ...rating, label: "Old rating" }, { key: "dropped", label: "Dropped question", type: "TEXT" }]) },
    ]);
    const summary = await summarizeInformationFormResponses(target, "form-1", { q: "", from: "", to: "" });
    expect(summary).toMatchObject({ total: MAX_EXPORT_ROWS + 5, read: 2, capped: true, limit: MAX_EXPORT_ROWS });
    expect(summary.questions.map((question) => [question.key, question.label, question.answered])).toEqual([["overall", "Overall rating", 2], ["dropped", "Dropped question", 1]]);
    expect(summary.questions[0]!.choices.map((choice) => [choice.value, choice.count])).toEqual([["Good", 1], ["Fair", 0], ["Poor", 1]]);
    expect(response.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: MAX_EXPORT_ROWS, where: { formId: "form-1" } }));
  });

  it("applies the filters to the CSV too and notes only that it was filtered in the audit", async () => {
    const response = installPrisma();
    response.count.mockResolvedValue(1);
    response.findMany.mockResolvedValue([{ answers: { comment: "x" }, attendeeAccountId: null, submittedAt: new Date("2026-10-02T00:00:00Z"), version: { versionNumber: 1 } }]);
    await buildInformationFormResponsesCsv(target, "form-1", "user-1", { q: "", from: "2026-10-01", to: "" });
    expect(response.count).toHaveBeenCalledWith({ where: { formId: "form-1", submittedAt: { gte: new Date("2026-10-01T05:00:00.000Z") } } });
    expect(state.audit).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ filtered: true, rowCount: 1 }) }));
  });
});

describe("responses view with filters (#2219)", () => {
  const row = { id: "r1", versionNumber: 1, submittedAt: new Date("2026-10-21T15:00:00Z"), signedIn: true, review: { handled: false, handledAt: null, handledByName: null, note: "", noteUpdatedAt: null, noteUpdatedByName: null }, answers: [{ key: "overall", label: "Rating", type: "SELECT", value: "Good" }] };
  function render(overrides: Record<string, unknown> = {}) {
    return renderToStaticMarkup(createElement(InformationFormResponsesView, {
      views: [{ key: "responses", label: "Responses", href: "/r", current: true }], formName: "Camp survey", total: 1, allTotal: 4, rows: [row], selected: null, exportHref: "/api/x/export", rowHref: (id: string) => `/r?response=${id}`, closeHref: "/r", nextHref: null,
      formAction: "/information-forms/responses", hiddenParams: { event: "e1", form: "f1" }, clearHref: "/r", viewHref: (view: string) => `/r?view=${view}`,
      filters: { q: "good", from: "2026-10-01", to: "" }, ...overrides,
    } as never));
  }

  it("shows the search, dates, the filtered count and carries the filters into the CSV link", () => {
    const html = render();
    expect(html).toContain("1 of 4 responses");
    expect(html).toContain('name="q"');
    expect(html).toContain('value="good"');
    expect(html).toContain('name="from"');
    expect(html).toContain('name="event"');
    expect(html).toContain('href="/api/x/export?q=good&amp;from=2026-10-01"');
    expect(html).toContain("Clear filters");
  });

  it("says nothing matches, and keeps the way to clear, when the filters select nothing", () => {
    const html = render({ total: 0, rows: [] });
    expect(html).toContain("No responses match these filters.");
    expect(html).toContain("Clear filters");
  });

  it("draws the summary with counts and percents as text, not color alone", () => {
    const html = render({ view: "summary", rows: [], summary: { total: 1, read: 1, capped: false, limit: MAX_EXPORT_ROWS, questions: [
      { key: "overall", label: "Overall rating", type: "SELECT", answered: 1, kind: "choice", multiple: false, recent: [], choices: [{ value: "Good", count: 1, percent: 100 }, { value: "Poor", count: 0, percent: 0 }] },
      { key: "comment", label: "Comments", type: "LONG_TEXT", answered: 1, kind: "text", multiple: false, choices: [], recent: ["Great weekend"] },
    ] } });
    expect(html).toContain("Overall rating");
    expect(html).toContain("1 (100%)");
    expect(html).toContain("0 (0%)");
    expect(html).toContain("1 of 1 answered");
    expect(html).toContain("Great weekend");
    expect(html).not.toContain("<table");
    expect(html).not.toContain("Counted the newest");
  });

  it("notes that a search was capped, without calling it a count of what is shown", () => {
    const html = render({ searchCapped: true });
    expect(html).toContain("Searched the newest 20,000 responses in this date range; narrow the dates to search older ones.");
    expect(html).not.toContain("Showing");
    expect(render()).not.toContain("Searched the newest");
  });

  it("says when the summary was capped", () => {
    const html = render({ view: "summary", rows: [], summary: { total: 25000, read: 20000, capped: true, limit: 20000, questions: [] } });
    expect(html).toContain("Counted the newest 20,000 of 25,000 responses.");
  });

  it("steps to the previous and next response", () => {
    const html = render({ selected: row, previousHref: "/r?response=r0", followingHref: "/r?response=r2" });
    expect(html).toContain('href="/r?response=r0"');
    expect(html).toContain("Previous response (newer)");
    expect(html).toContain('href="/r?response=r2"');
    expect(html).toContain("Next response (older)");
  });
});
